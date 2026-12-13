// MANUAL BASELINE – hand-written the way a QA engineer would automate this case (no agent involved).
/// <reference types="cypress" />
export {};
const BASE = 'http://localhost:4173';

describe('REQ_102', () => {
  it('TC_203: Consent is required before booking', () => {
    cy.visit(`${BASE}/book.html`);
    cy.get('#patientName').type('Ravi Kumar');
    cy.get('#department').select('Orthopaedics');
    cy.contains('button', 'Book appointment').click();
    cy.get('#bookingMessage').should('have.text', 'Please accept the clinic terms');
  });
});
