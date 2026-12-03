#!/usr/bin/env bash
# Deploy blue-green de producción, sin caída: levanta el color libre con
# docker-compose.prod-app.yml, espera a que esté sano, mueve el tráfico en
# Traefik y baja el color anterior. Lo ejecuta el workflow de CI en el VPS.
set -euo pipefail

REPO_DIR="/docker/dermicapro-intranet"
STATE_FILE="${REPO_DIR}/active-color.txt"
TRAEFIK_DYNAMIC="${REPO_DIR}/traefik/dynamic/production.yml"
APP_COMPOSE="${REPO_DIR}/docker-compose.prod-app.yml"

# docker compose sobre la app de un color: app_compose <color> <args...>
app_compose() {
  local color="$1"; shift
  COLOR="$color" docker compose -p "dermicapro-${color}" -f "$APP_COMPOSE" "$@"
}

container_running() {
  docker ps --format '{{.Names}}' | grep -qx "$1"
}

# Espera a que un contenedor esté healthy; si no, baja el color nuevo y sale.
wait_healthy() {
  local container="$1" attempts="$2" i status
  echo "[deploy] Esperando ${container}..."
  for i in $(seq 1 "$attempts"); do
    status=$(docker inspect --format='{{.State.Health.Status}}' "$container" 2>/dev/null || echo "missing")
    if [ "$status" = "healthy" ]; then
      echo "[deploy] ${container} OK"
      return 0
    fi
    echo "  ($i/$attempts) ${container}=$status"; sleep 5
  done
  echo "[deploy] ERROR: ${container} no llegó a healthy. Se baja ${NEW_COLOR}; el tráfico sigue en ${ACTIVE}."
  app_compose "$NEW_COLOR" down --remove-orphans
  exit 1
}

# -----------------------------------------------
# Infraestructura permanente: red y base de datos
# -----------------------------------------------
ensure_infrastructure() {
  if ! docker network inspect dermicapro-prod-network >/dev/null 2>&1; then
    echo "[infra] Creando red dermicapro-prod-network..."
    docker network create dermicapro-prod-network
  fi

  container_running dermicapro-db-prod && return 0

  echo "[infra] Arrancando base de datos..."
  docker compose -p dermicapro-db -f "${REPO_DIR}/docker-compose.prod-db.yml" up -d
  for i in $(seq 1 20); do
    status=$(docker inspect --format='{{.State.Health.Status}}' dermicapro-db-prod 2>/dev/null || echo "missing")
    [ "$status" = "healthy" ] && { echo "[infra] Base de datos lista."; return 0; }
    echo "  ($i/20) db=$status"; sleep 3
  done
  echo "[infra] ERROR: la base de datos no respondió."
  exit 1
}

# Escribe la ruta de Traefik hacia el frontend de un color.
# - No está en git: el `git reset --hard` del workflow la devolvería a la del
#   repo y el tráfico iría al color equivocado (caída del 2026-11-20).
# - Se escribe en un temporal y se renombra: Traefik nunca lee un YAML a medias.
# - priority fija: si otro contenedor reclama el dominio con labels, empataría
#   (Traefik usa el largo de la regla) y se quedaría con parte de las visitas.
write_traefik_config() {
  local color="$1"
  mkdir -p "$(dirname "$TRAEFIK_DYNAMIC")"
  cat > "${TRAEFIK_DYNAMIC}.tmp" << YAML
# Gestionado por scripts/deploy-prod.sh — no editar manualmente
http:
  routers:
    production:
      rule: "Host(\`dermicapro.app\`) || Host(\`www.dermicapro.app\`)"
      priority: 1000
      entryPoints:
        - websecure
      tls:
        certResolver: letsencrypt
      service: production-active

  services:
    production-active:
      loadBalancer:
        servers:
          - url: "http://dermicapro-frontend-${color}:80"
        healthCheck:
          path: /health
          interval: 10s
          timeout: 3s
YAML
  mv -f "${TRAEFIK_DYNAMIC}.tmp" "$TRAEFIK_DYNAMIC"
}

# Contenedores que reclaman dermicapro.app con labels de Traefik (no deberían
# existir: el dominio sólo lo sirve la ruta de arriba).
warn_domain_claimers() {
  local name rules
  for name in $(docker ps --filter "label=traefik.enable=true" --format '{{.Names}}'); do
    rules=$(docker inspect --format '{{range $k, $v := .Config.Labels}}{{$k}}={{$v}}{{"\n"}}{{end}}' "$name" \
      | grep -E '^traefik\.http\.routers\.[^.]+\.rule=' || true)
    if printf '%s' "$rules" | grep -qE 'Host\(`(www\.)?dermicapro\.app`\)'; then
      echo "[deploy] AVISO: ${name} también reclama dermicapro.app en Traefik. Revisarlo y quitarle esas labels."
    fi
  done
}

# El stack del antiguo docker-compose.prod.yml (ya no existe en el repo). Su
# backend escribiría en la base de producción con código viejo. Se elimina
# después de mover el tráfico, para no dejar nunca la web sin quien responda.
# La base dermicapro-db-prod no se toca.
remove_legacy_stack() {
  local legacy
  for legacy in dermicapro-frontend-prod dermicapro-backend-prod; do
    if docker ps -a --format '{{.Names}}' | grep -qx "$legacy"; then
      echo "[deploy] AVISO: eliminando el contenedor viejo ${legacy}."
      docker rm -f "$legacy" >/dev/null || echo "[deploy] AVISO: no se pudo eliminar ${legacy}."
    fi
  done
}

# -----------------------------------------------
# Deploy
# -----------------------------------------------
ensure_infrastructure
warn_domain_claimers

ACTIVE=$(cat "$STATE_FILE" 2>/dev/null || echo "blue")
NEW_COLOR=$([ "$ACTIVE" = "blue" ] && echo "green" || echo "blue")
echo "[deploy] Activo: $ACTIVE -> Desplegando: $NEW_COLOR"

# 0. Si el color activo está arriba, el tráfico tiene que ir a él (repara la
#    ruta si falta o quedó desalineada) y el otro color puede limpiarse: restos
#    de un deploy fallido harían chocar los nombres de contenedor.
if container_running "dermicapro-frontend-${ACTIVE}"; then
  write_traefik_config "$ACTIVE"
  app_compose "$NEW_COLOR" down --remove-orphans
fi

# 1. Construir el color nuevo
echo "[deploy] Construyendo $NEW_COLOR..."
app_compose "$NEW_COLOR" build --no-cache

# 2. Migraciones, una sola vez, con el color activo todavía sirviendo
echo "[deploy] Ejecutando migraciones..."
app_compose "$NEW_COLOR" run --rm backend sh -c "npx prisma migrate deploy"

# 3. Levantar el color nuevo y esperar a que esté sano
echo "[deploy] Levantando $NEW_COLOR..."
app_compose "$NEW_COLOR" up -d --no-build
wait_healthy "dermicapro-backend-${NEW_COLOR}" 30
wait_healthy "dermicapro-frontend-${NEW_COLOR}" 12

# 4. Mover el tráfico (Traefik lee el archivo en 1-2 s, sin reinicio)
write_traefik_config "$NEW_COLOR"
echo "$NEW_COLOR" > "$STATE_FILE"
echo "[deploy] Tráfico -> $NEW_COLOR"

# 5. Dejar terminar las conexiones del color anterior y bajarlo.
#    --remove-orphans también baja contenedores creados con nombres de servicio
#    anteriores (backend-blue / frontend-green de los compose por color).
#    Desde aquí el tráfico ya está en el color nuevo: un fallo sólo se avisa.
echo "[deploy] Drenando conexiones de $ACTIVE (30s)..."
sleep 30
echo "[deploy] Bajando $ACTIVE..."
app_compose "$ACTIVE" down --remove-orphans || echo "[deploy] AVISO: no se pudo bajar ${ACTIVE}; revisarlo a mano."
remove_legacy_stack

docker image prune -f
echo "[deploy] Deploy completo. Activo: $NEW_COLOR"
