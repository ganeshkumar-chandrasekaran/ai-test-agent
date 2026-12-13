// MANUAL BASELINE – hand-written the way a QA engineer would automate this case (no agent involved).
/// <reference types="cypress" />
export {};
const BASE = 'http://localhost:4173';

describe('REQ_002', () => {
  it('TC_003: Login requires username and password', () => {
    cy.visit(`${BASE}/login.html`);
    cy.contains('button', 'Login').click();
    cy.get('[role=alert]').should('have.text', 'Username and password are required');
  });
});
