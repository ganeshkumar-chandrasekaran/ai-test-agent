// MANUAL BASELINE – hand-written the way a QA engineer would automate this case (no agent involved).
/// <reference types="cypress" />
export {};
const BASE = 'http://localhost:4173';

describe('REQ_005', () => {
  it('TC_006: User can log out', () => {
    cy.env(['DEMO_USERNAME', 'DEMO_PASSWORD'], { log: false }).then(({ DEMO_USERNAME, DEMO_PASSWORD }) => {
      cy.visit(`${BASE}/login.html`);
      cy.get('#username').type(DEMO_USERNAME, { log: false });
      cy.get('#password').type(DEMO_PASSWORD, { log: false });
      cy.contains('button', 'Login').click();
      cy.contains('a', 'Logout').click();
      cy.contains('h1', 'Login').should('be.visible');
    });
  });
});
