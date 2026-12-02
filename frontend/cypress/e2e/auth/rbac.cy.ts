describe('Control de acceso por rol (RBAC)', () => {
  it('asistente no ve Empleados ni Analíticas en el menú, y sí sus Comisiones', () => {
    cy.loginAsAssistantAndVisit('/');
    cy.contains('a', 'Empleados').should('not.exist');
    cy.contains('a', 'Comisiones').scrollIntoView().should('be.visible');
    cy.contains('a', 'Analíticas').should('not.exist');
  });

  it('asistente sí ve Dashboard, Pacientes y Citas', () => {
    cy.loginAsAssistantAndVisit('/');
    cy.contains('a', 'Dashboard').should('be.visible');
    cy.contains('a', 'Pacientes').should('be.visible');
    cy.contains('a', 'Citas').should('be.visible');
  });

  it('médico no ve Empleados ni Analíticas en el menú, y sí sus Comisiones', () => {
    cy.loginAsMedicalAndVisit('/');
    cy.contains('a', 'Empleados').should('not.exist');
    cy.contains('a', 'Comisiones').scrollIntoView().should('be.visible');
    cy.contains('a', 'Analíticas').should('not.exist');
  });

  it('ventas ve Servicios y sus Comisiones, pero no Empleados', () => {
    cy.loginAsSalesAndVisit('/');
    cy.contains('a', 'Servicios').should('be.visible');
    cy.contains('a', 'Empleados').should('not.exist');
    cy.contains('a', 'Comisiones').scrollIntoView().should('be.visible');
    cy.contains('a', 'Analíticas').should('not.exist');
  });

  it('admin ve todas las secciones del menú', () => {
    cy.loginAsAdminAndVisit('/');
    // El menú del admin no entra entero en 720px de alto y la navegación hace
    // scroll: se comprueba que cada sección sea alcanzable, no que quepa sin
    // desplazarse.
    ['Empleados', 'Comisiones', 'Inventario', 'Analíticas', 'Servicios'].forEach((section) => {
      cy.contains('a', section).scrollIntoView().should('be.visible');
    });
  });

  it('la API de usuarios rechaza tokens inválidos', () => {
    cy.request({
      method: 'GET',
      url: '/api/users',
      headers: { Authorization: 'Bearer token-invalido' },
      failOnStatusCode: false,
    }).its('status').should('eq', 401);
  });
});
