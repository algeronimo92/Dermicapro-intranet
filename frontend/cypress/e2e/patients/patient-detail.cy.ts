describe("Detalle de paciente", () => {
  let patientId: string;

  before(() => {
    cy.getAccessToken(
      Cypress.env("adminEmail"),
      Cypress.env("adminPassword"),
    ).then((token) => {
      const uniqueSuffix = Date.now().toString().slice(-6);
      cy.request({
        method: "POST",
        url: "/api/patients",
        headers: { Authorization: `Bearer ${token}` },
        body: {
          firstName: "María",
          lastName: "DetallePrueba",
          dni: `88${uniqueSuffix}`,
          dateOfBirth: "1990-03-20",
          sex: "F",
          phone: "912345678",
        },
      }).then(({ body: patient }) => {
        patientId = patient.id;
      });
    });
  });

  it("muestra la información del paciente en la página de detalle", () => {
    cy.loginAsAdminAndVisit(`/patients/${patientId}`);
    cy.contains("María").should("be.visible");
    cy.contains("DetallePrueba").should("be.visible");
    cy.contains("36 años").should("be.visible");
    cy.contains("Femenino").should("be.visible");
    cy.contains("912345678").should("be.visible");
  });

  it("navega desde la lista de pacientes al detalle al hacer clic", () => {
    cy.loginAsAdminAndVisit("/patients");
    cy.get('input[placeholder="Nombre, DNI, teléfono…"]').type("DetallePrueba");
    cy.wait(400);
    cy.contains("DetallePrueba").click();
    cy.url().should("include", `/patients/${patientId}`);
  });

  it("muestra el botón de volver a la lista", () => {
    cy.loginAsAdminAndVisit(`/patients/${patientId}`);
    cy.contains(/volver|pacientes/i).should("be.visible");
  });
});

/**
 * Cancelar un tratamiento ya pagado (ninguna sesión hecha): lo pagado pasa al
 * saldo a favor del paciente en una sola operación, y administración puede
 * deshacerlo desde el historial.
 */
describe("Concluir tratamiento con devolución a saldo", () => {
  let patientId: string;
  let price: number;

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
          firstName: "Concluye",
          lastName: "TratamientoPrueba",
          dni: `66${uniqueSuffix}`,
          dateOfBirth: "1991-07-15",
          sex: "F",
          phone: "923456789",
        },
      }).then(({ body: patient }) => {
        patientId = patient.id;
        cy.request({ method: "GET", url: "/api/services", headers }).then(
          ({ body: services }) => {
            const servicePackage = services
              .flatMap((s: any) => s.packages ?? [])
              .find((p: any) => Number(p.price) > 0);
            expect(servicePackage, "el seed debe crear un paquete con precio").to
              .exist;
            price = Number(servicePackage.price);

            cy.request({
              method: "POST",
              url: "/api/appointments",
              headers,
              body: {
                patientId,
                scheduledDate: new Date(
                  Date.now() + 72 * 60 * 60 * 1000,
                ).toISOString(),
                services: [
                  {
                    servicePackageId: servicePackage.id,
                    sessionNumber: 1,
                    tempPackageId: "pkg-test-1",
                  },
                ],
              },
            }).then(({ body: appointment }) => {
              const serviceInstanceId =
                appointment.appointmentServices[0].serviceInstanceId;
              cy.request({
                method: "POST",
                url: "/api/payment-orders",
                headers,
                body: { serviceInstanceIds: [serviceInstanceId], patientId },
              }).then(({ body: paymentOrder }) => {
                cy.request({
                  method: "POST",
                  url: "/api/payments",
                  headers,
                  body: {
                    patientId,
                    paymentOrderId: paymentOrder.id,
                    amountPaid: price,
                    paymentMethod: "cash",
                    paymentType: "payment_order_payment",
                  },
                });
              });
            });
          },
        );
      });
    });
  });

  it("pasa lo pagado a saldo a favor al cancelar el tratamiento", () => {
    cy.loginAsAdminAndVisit(`/patients/${patientId}`);
    cy.contains("button", "Cancelar tratamiento", { timeout: 8000 }).click();

    // El resumen lo calcula el servidor: todo lo pagado vuelve como saldo.
    cy.get('[data-testid="package-adjustment-summary"]', { timeout: 8000 })
      .should("contain.text", "Se suma a su saldo a favor")
      .and("contain.text", `S/. ${price.toFixed(2)}`);

    // Sin motivo no se puede confirmar.
    cy.contains("button", /Cancelar y sumar .* a su saldo a favor/).should("be.disabled");
    cy.get("#conclude-reason").select("patient_declined");
    cy.contains("button", /Cancelar y sumar .* a su saldo a favor/).click();
    cy.contains("button", "Sí, cancelar tratamiento").click();

    // El aviso sale arriba de la ficha y la página quedó desplazada hacia los
    // tratamientos: se lleva a la vista antes de comprobarlo.
    cy.contains("Tratamiento concluido.", { timeout: 8000 })
      .scrollIntoView()
      .should("be.visible");
    cy.contains("Devolución por tratamiento concluido").should("exist");
    cy.contains("button", "Cancelar tratamiento").should("not.exist");
  });

  it("administración deshace la conclusión desde el historial", () => {
    cy.loginAsAdminAndVisit(`/patients/${patientId}/history`);
    cy.contains("Tratamiento concluido anticipadamente", { timeout: 8000 }).should(
      "be.visible",
    );
    cy.contains("button", "Deshacer conclusión").click();

    cy.get('[data-testid="revert-conclusion-summary"]', { timeout: 8000 }).should(
      "contain.text",
      "Se descuenta de su saldo a favor",
    );
    cy.get("#revert-reason").type("Prueba automática");
    cy.contains(".modal-content button", "Deshacer conclusión").click();

    cy.contains("Tratamiento concluido anticipadamente", { timeout: 8000 }).should(
      "not.exist",
    );
    // El tratamiento vuelve a estar activo en la ficha.
    cy.visit(`/patients/${patientId}`);
    cy.contains("button", "Cancelar tratamiento", { timeout: 8000 })
      .scrollIntoView()
      .should("be.visible");
  });
});

/**
 * Devolver dinero al paciente: el retiro descuenta el saldo a favor y queda en
 * los movimientos; administración puede anularlo y el dinero vuelve al saldo.
 */
describe("Retiro de saldo a favor", () => {
  let patientId: string;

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
          firstName: "Retira",
          lastName: "SaldoPrueba",
          dni: `44${uniqueSuffix}`,
          dateOfBirth: "1988-02-11",
          sex: "M",
          phone: "934567123",
        },
      }).then(({ body: patient }) => {
        patientId = patient.id;
        cy.request({
          method: "POST",
          url: `/api/patients/${patientId}/add-credit`,
          headers,
          body: { amount: 75, paymentMethod: "cash" },
        });
      });
    });
  });

  it("registra la entrega de todo el saldo y lo deja en cero", () => {
    cy.loginAsAdminAndVisit(`/patients/${patientId}`);
    cy.contains("button", "Devolver dinero al paciente", { timeout: 8000 })
      .scrollIntoView()
      .click();

    // Sin monto y sin nota no se puede registrar.
    cy.contains("button", "Registrar retiro").should("be.disabled");
    cy.contains("button", "Todo el saldo").click();
    cy.get("#withdraw-amount").should("have.value", "75.00");
    cy.get('[data-method="yape"]').click();
    cy.get("#withdraw-note").type("Entregado al paciente · prueba automática");
    cy.contains("button", "Registrar retiro").click();
    cy.contains("button", /Sí, entregué S\/\. 75\.00 \(Yape\)/).click();

    // Con el saldo en cero ya no se ofrece devolver dinero.
    cy.contains("button", "Devolver dinero al paciente", { timeout: 8000 }).should(
      "not.exist",
    );
    cy.contains("Dinero devuelto al paciente (Yape)").should("exist");
  });

  it("el retiro aparece en Pagos, en «Dinero devuelto»", () => {
    cy.loginAsAdminAndVisit("/payments");
    cy.get('[data-testid="payments-tab-withdrawals"]', { timeout: 8000 }).click();
    cy.get("#withdrawals-search").type("SaldoPrueba{enter}");
    cy.get('[data-testid="withdrawal-row"]', { timeout: 8000 })
      .should("contain.text", "Retira SaldoPrueba")
      .and("contain.text", "75.00")
      .and("contain.text", "Entregado al paciente · prueba automática")
      .and("contain.text", "Vigente");
  });

  it("administración anula el retiro y el dinero vuelve al saldo", () => {
    cy.loginAsAdminAndVisit(`/patients/${patientId}/payment-orders`);
    cy.contains("Dinero devuelto al paciente (Yape)", { timeout: 8000 }).should(
      "exist",
    );
    cy.contains("button", "Anular").scrollIntoView().click();
    cy.get("#void-withdrawal-reason").type("Prueba automática");
    cy.contains("button", "Anular retiro").click();

    cy.contains("Retiro anulado", { timeout: 8000 }).should("exist");
    cy.contains("Balance actual: S/. 75.00").should("exist");
  });
});

