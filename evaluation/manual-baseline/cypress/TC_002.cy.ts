// MANUAL BASELINE – hand-written the way a QA engineer would automate this case (no agent involved).
/// <reference types="cypress" />
export {};
const BASE = 'http://localhost:4173';

describe('REQ_001', () => {
  it('TC_002: Login fails with wrong password', () => {
    cy.env(['DEMO_USERNAME', 'DEMO_INVALID_PASSWORD'], { log: false }).then(({ DEMO_USERNAME, DEMO_INVALID_PASSWORD }) => {
      cy.visit(`${BASE}/login.html`);
      cy.get('#username').type(DEMO_USERNAME, { log: false });
      cy.get('#password').type(DEMO_INVALID_PASSWORD, { log: false });
      cy.contains('button', 'Login').click();
      cy.get('#loginError').should('have.text', 'Invalid username or password');
    });
  });
});
