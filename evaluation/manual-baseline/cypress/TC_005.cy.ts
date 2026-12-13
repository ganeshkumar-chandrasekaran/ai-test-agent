// MANUAL BASELINE – hand-written the way a QA engineer would automate this case (no agent involved).
/// <reference types="cypress" />
export {};
const BASE = 'http://localhost:4173';

describe('REQ_004', () => {
  it('TC_005: Add a product to the cart', () => {
    cy.visit(`${BASE}/products.html`);
    cy.contains('button', 'Add to Cart').click();
    cy.get('#cartCount').should('have.text', '1');
  });
});
