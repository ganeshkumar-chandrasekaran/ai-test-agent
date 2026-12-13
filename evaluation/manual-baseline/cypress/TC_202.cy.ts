// MANUAL BASELINE – hand-written the way a QA engineer would automate this case (no agent involved).
/// <reference types="cypress" />
export {};
const BASE = 'http://localhost:4173';

describe('REQ_101', () => {
  it('TC_202: Patient name is required', () => {
    cy.visit(`${BASE}/book.html`);
    cy.get('#department').select('Dermatology');
    cy.get('#consent').check();
    cy.contains('button', 'Book appointment').click();
    cy.get('#bookingMessage').should('have.text', 'Patient name is required');
  });
});
