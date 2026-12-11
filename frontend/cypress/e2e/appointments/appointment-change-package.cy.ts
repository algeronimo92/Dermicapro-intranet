/**
 * Cambiar el paquete de un tratamiento antes de su primera sesión, desde el
 * detalle de la cita: se elige otro paquete del mismo servicio y el sistema
 * calcula el resto.
 */
describe("Cambiar paquete desde la cita", () => {
  let appointmentId: string;
  let patientId: string;
  let targetPackageId: string;

  before(() => {
    cy.getAccessToken(
      Cypress.env("adminEmail"),
      Cypress.env("adminPassword"),
    ).then((token) => {
      const headers = { Authorization: `Bearer ${token}` };
      const uniqueSuffix = Date.now().toString().slice(-6);
      cy.request({
        method: "POST",
        url: "/api/patients",
        headers,
        body: {
          firstName: "Cambia",
          lastName: "PaquetePrueba",
          dni: `33${uniqueSuffix}`,
          dateOfBirth: "1993-05-09",
          sex: "F",
          phone: "945678123",
        },
      }).then(({ body: patient }) => {
        patientId = patient.id;
        cy.request({ method: "GET", url: "/api/services", headers }).then(
          ({ body: services }) => {
            // Un servicio con al menos dos paquetes activos: se vende uno y se cambia por otro.
            const service = services.find(
              (s: any) =>
                (s.packages ?? []).filter((p: any) => p.isActive !== false)
                  .length >= 2,
            );
            expect(service, "el seed debe tener un servicio con dos paquetes")
              .to.exist;
            const [sold, target] = service.packages.filter(
              (p: any) => p.isActive !== false,
            );
            targetPackageId = target.id;

            cy.request({
              method: "POST",
              url: "/api/appointments",
              headers,
              body: {
                patientId: patient.id,
                scheduledDate: new Date(
                  Date.now() + 96 * 60 * 60 * 1000,
                ).toISOString(),
                services: [
                  {
                    servicePackageId: sold.id,
                    sessionNumber: 1,
                    tempPackageId: "pkg-test-1",
                  },
                ],
              },
            }).then(({ body: appointment }) => {
              appointmentId = appointment.id;
            });
          },
        );
      });
    });
  });

  it("cambia el paquete del tratamiento y lo dice en la cita", () => {
    cy.loginAsAdminAndVisit(`/appointments/${appointmentId}`);
    cy.get('[data-testid="change-package-button"]', { timeout: 8000 })
      .scrollIntoView()
      .click();

    // Sin elegir paquete no se puede confirmar.
    cy.contains(".modal-content button", /^Cambiar paquete$/).should(
      "be.disabled",
    );
    cy.get(`[data-package-id="${targetPackageId}"]`, { timeout: 8000 }).click();
    cy.get('[data-testid="change-package-summary"]', { timeout: 8000 }).should(
      "contain.text",
      "Precio del tratamiento",
    );
    cy.contains(".modal-content button", /^Cambiar paquete$/).click();

    cy.contains("Paquete cambiado", { timeout: 8000 })
      .scrollIntoView()
      .should("be.visible");
  });

  it("el cambio queda escrito en la cita y en el historial del paciente", () => {
    // En la cita, junto al tratamiento: de qué paquete a cuál y qué pasó con el saldo.
    cy.loginAsAdminAndVisit(`/appointments/${appointmentId}`);
    cy.get('[data-testid="package-event"][data-kind="package_change"]', {
      timeout: 8000,
    })
      .should("contain.text", "Cambio de paquete")
      .and("contain.text", "Precio:")
      .and("contain.text", "saldo a favor");

    // Y en el historial, aunque el cambio no haya movido saldo.
    cy.visit(`/patients/${patientId}/history`);
    cy.get(
      '[data-testid="history-package-event"][data-kind="package_change"]',
      { timeout: 8000 },
    )
      .should("contain.text", "Cambio de paquete")
      .and("contain.text", "No movió el saldo a favor");
  });
});
