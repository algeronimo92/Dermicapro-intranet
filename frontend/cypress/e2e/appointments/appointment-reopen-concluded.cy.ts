/**
 * Reabrir una cita atendida cuyo tratamiento ya fue concluido.
 *
 * El servidor no lo permite (la conclusión contó esta sesión como hecha), así
 * que la pantalla no ofrece «Reabrir Atención»: explica por qué y, a
 * administración, le da «Deshacer conclusión» ahí mismo. Deshecha la
 * conclusión, la cita se puede reabrir y cancelar.
 */
describe("Reabrir una cita con el tratamiento concluido", () => {
  let appointmentId: string;
  let serviceInstanceId: string;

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
          firstName: "Reabre",
          lastName: "ConcluidoPrueba",
          dni: `44${uniqueSuffix}`,
          dateOfBirth: "1991-03-14",
          sex: "F",
          phone: "945678124",
        },
      }).then(({ body: patient }) => {
        cy.request({ method: "GET", url: "/api/services", headers }).then(
          ({ body: services }) => {
            // Un paquete de varias sesiones: con una hecha todavía se puede concluir.
            const multiSession = services
              .flatMap((s: any) => s.packages ?? [])
              .find((p: any) => p.isActive !== false && p.sessions >= 2);
            expect(
              multiSession,
              "el seed debe tener un paquete de varias sesiones",
            ).to.exist;

            cy.request({
              method: "POST",
              url: "/api/appointments",
              headers,
              body: {
                patientId: patient.id,
                scheduledDate: new Date().toISOString(),
                services: [
                  {
                    servicePackageId: multiSession.id,
                    sessionNumber: 1,
                    tempPackageId: "pkg-test-1",
                  },
                ],
              },
            }).then(({ body: appointment }) => {
              appointmentId = appointment.id;
              serviceInstanceId =
                appointment.appointmentServices[0].serviceInstance.id;

              // Atender la cita y concluir el tratamiento, como lo haría el personal.
              cy.request({ method: "GET", url: "/api/auth/me", headers }).then(
                ({ body: me }) => {
                  cy.request({
                    method: "POST",
                    url: `/api/appointments/${appointmentId}/attendees`,
                    headers,
                    body: { userId: me.id },
                  });
                  cy.request({
                    method: "PUT",
                    url: `/api/appointments/${appointmentId}`,
                    headers,
                    body: { status: "in_progress" },
                  });
                  cy.request({
                    method: "POST",
                    url: `/api/appointments/${appointmentId}/attend`,
                    headers,
                    body: {},
                  });
                  cy.request({
                    method: "POST",
                    url: `/api/service-instances/${serviceInstanceId}/conclude/preview`,
                    headers,
                    body: {},
                  }).then(({ body: preview }) => {
                    cy.request({
                      method: "POST",
                      url: `/api/service-instances/${serviceInstanceId}/conclude`,
                      headers,
                      body: {
                        reason: "patient_declined",
                        clientRequestId: `cy-${Date.now()}`,
                        expectedCreditAmount: preview.creditAmount,
                      },
                    });
                  });
                },
              );
            });
          },
        );
      });
    });
  });

  it("el servidor sigue sin dejar reabrir la cita mientras el tratamiento esté concluido", () => {
    cy.getAccessToken(
      Cypress.env("adminEmail"),
      Cypress.env("adminPassword"),
    ).then((token) => {
      cy.request({
        method: "PUT",
        url: `/api/appointments/${appointmentId}`,
        headers: { Authorization: `Bearer ${token}` },
        body: { status: "in_progress" },
        failOnStatusCode: false,
      }).then(({ status, body }) => {
        expect(status).to.eq(409);
        expect(body.error).to.contain("Deshaga primero la conclusión");
      });
    });
  });

  it("personal médico: ve el aviso, sin «Reabrir Atención» y sin botón para deshacer", () => {
    cy.loginAsMedicalAndVisit(`/appointments/${appointmentId}`);
    cy.get('[data-testid="concluded-treatment-notice"]', { timeout: 8000 })
      .should(
        "contain.text",
        "Este tratamiento ya fue concluido. Para reabrir o cancelar esta cita, primero deshaga la conclusión.",
      )
      .and("contain.text", "Sólo administración puede deshacer una conclusión");
    cy.contains("button", "Reabrir Atención").should("not.exist");
    cy.get('[data-testid="revert-conclusion-button"]').should("not.exist");
  });

  it("administración: deshace la conclusión desde el aviso, reabre la cita y la cancela", () => {
    cy.loginAsAdminAndVisit(`/appointments/${appointmentId}`);
    cy.get(".status-badge-large", { timeout: 8000 }).should(
      "contain.text",
      "Atendida",
    );

    // Con el tratamiento concluido no se ofrece reabrir: se explica y se da la salida.
    cy.get('[data-testid="concluded-treatment-notice"]').should(
      "contain.text",
      "Este tratamiento ya fue concluido. Para reabrir o cancelar esta cita, primero deshaga la conclusión.",
    );
    cy.contains("button", "Reabrir Atención").should("not.exist");

    // Deshacer la conclusión sin salir de la cita.
    cy.get('[data-testid="revert-conclusion-button"]').click();
    cy.get('[data-testid="revert-conclusion-summary"]', {
      timeout: 8000,
    }).should("be.visible");
    cy.get("#revert-reason").type("Se concluyó por error");
    cy.contains(".modal-content button", /Deshacer/).click();

    // La cita se recarga sola: ya no hay aviso y se puede reabrir.
    cy.contains("Conclusión deshecha", { timeout: 8000 }).should("exist");
    cy.get('[data-testid="concluded-treatment-notice"]').should("not.exist");
    cy.contains("button", "Reabrir Atención").click();
    cy.contains("Confirmar cambio de estado").should("be.visible");
    cy.get(".sts-confirm__ok").click();
    cy.get(".status-badge-large", { timeout: 8000 }).should(
      "contain.text",
      "En Atención",
    );
    // El cuadro de confirmación no queda abierto.
    cy.contains("Confirmar cambio de estado").should("not.exist");

    // Y cancelar.
    cy.contains("button", /^Cancelar$/).click();
    cy.contains("Confirmar cambio de estado").should("be.visible");
    cy.get(".sts-confirm__ok").click();
    cy.get(".status-badge-large", { timeout: 8000 }).should(
      "contain.text",
      "Cancelada",
    );
  });

  it("si el cambio de estado falla, el cuadro de confirmación se cierra y el error queda a la vista", () => {
    // La cita quedó cancelada; se fuerza un rechazo del servidor al reactivarla.
    cy.intercept("PUT", `/api/appointments/${appointmentId}`, {
      statusCode: 409,
      body: { error: "La cita ya fue cambiada por otra persona. Actualice la lista y revise cómo quedó." },
    }).as("rejected");
    cy.loginAsAdminAndVisit(`/appointments/${appointmentId}`);
    cy.get(".status-badge-large", { timeout: 8000 }).should(
      "contain.text",
      "Cancelada",
    );

    cy.get(".sts-primary-btn").first().click();
    cy.contains("Confirmar cambio de estado").should("be.visible");
    cy.get(".sts-confirm__ok").click();
    cy.wait("@rejected");

    cy.contains("Confirmar cambio de estado").should("not.exist");
    cy.get(".sts-error")
      .should("be.visible")
      .and("contain.text", "La cita ya fue cambiada por otra persona");
    cy.get(".status-badge-large").should("contain.text", "Cancelada");
  });
});
