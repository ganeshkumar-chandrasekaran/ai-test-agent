// MANUAL BASELINE – hand-written the way a QA engineer would automate this case (no agent involved).
/// <reference types="cypress" />
export {};
const BASE = 'http://localhost:4173';

describe('REQ_003', () => {
  it('TC_004: Search returns matching products', () => {
    cy.visit(`${BASE}/products.html`);
    cy.get('input[placeholder="Search products"]').type('Laptop');
    cy.contains('button', 'Search').click();
    cy.get('#resultSummary').should('have.text', '2 products found');
  });
});
