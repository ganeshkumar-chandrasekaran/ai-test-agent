// MANUAL BASELINE – hand-written the way a QA engineer would automate this case (no agent involved).
/// <reference types="cypress" />
export {};
const BASE = 'http://localhost:4173';

describe('REQ_001', () => {
  it('TC_001: Valid user can log in', () => {
    cy.env(['DEMO_USERNAME', 'DEMO_PASSWORD'], { log: false }).then(({ DEMO_USERNAME, DEMO_PASSWORD }) => {
      cy.visit(`${BASE}/login.html`);
      cy.get('#username').type(DEMO_USERNAME, { log: false });
      cy.get('#password').type(DEMO_PASSWORD, { log: false });
      cy.contains('button', 'Login').click();
      cy.contains('h1', 'Dashboard').should('be.visible');
    });
  });
});
