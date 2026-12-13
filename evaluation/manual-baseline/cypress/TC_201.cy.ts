// MANUAL BASELINE – hand-written the way a QA engineer would automate this case (no agent involved).
/// <reference types="cypress" />
export {};
const BASE = 'http://localhost:4173';

describe('REQ_101', () => {
  it('TC_201: Patient can book an appointment', () => {
    cy.visit(`${BASE}/book.html`);
    cy.get('#patientName').type('Asha Rao');
    cy.get('#department').select('Cardiology');
    cy.get('#apptDate').type('2027-01-15');
    cy.get('#consent').check();
    cy.contains('button', 'Book appointment').click();
    cy.get('#bookingMessage').should('have.text', 'Appointment confirmed for Asha Rao in Cardiology on 2027-01-15');
  });
});
