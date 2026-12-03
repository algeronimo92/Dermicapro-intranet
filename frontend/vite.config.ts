import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';

// Id único de cada build. Va dentro del JS (__BUILD_ID__) y en /version.json:
// si no coinciden, la pestaña está corriendo un build anterior y se recarga
// (ver src/utils/versionGuard.ts).
const BUILD_ID = `${new Date().toISOString()}-${Math.random().toString(36).slice(2, 8)}`;

function versionFile(): Plugin {
  return {
    name: 'dermicapro-version-file',
    apply: 'build',
    generateBundle() {
      this.emitFile({
        type: 'asset',
        fileName: 'version.json',
        source: JSON.stringify({ buildId: BUILD_ID }),
      });
    },
  };
}

export default defineConfig(({ command }) => ({
  plugins: [react(), versionFile()],
  define: {
    // En desarrollo no hay version.json: el guardián no se activa.
    __BUILD_ID__: JSON.stringify(command === 'build' ? BUILD_ID : 'dev'),
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  server: {
    port: 5173,
    host: true, // Listen on all network interfaces
    watch: {
      // Forzar a Vite a revisar los archivos cada X tiempo en lugar de esperar eventos
      usePolling: true,
    },
    proxy: {
      '/api': {
        target: 'http://backend:5000',
        changeOrigin: true,
        secure: false,
      },
      '/uploads': {
        target: 'http://backend:5000',
        changeOrigin: true,
        secure: false,
      },
    },
    hmr: {
      clientPort: 5173,
    },
  },
}));
