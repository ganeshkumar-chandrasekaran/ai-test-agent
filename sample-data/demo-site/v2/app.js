// DemoShop v2 – empty-field message changed (simulated APPLICATION change -> must NOT be auto-healed)
// DemoShop – synthetic web application used only for testing the agent.
// Demo credentials (synthetic, not real): demo_user / Demo@123
const DEMO_USER = 'demo_user';
const DEMO_PASS = 'Demo@123';

function onLoginSubmit(event) {
  event.preventDefault();
  const u = document.getElementById('username').value.trim();
  const p = document.getElementById('password').value;
  const err = document.getElementById('loginError');
  if (!u || !p) { err.textContent = 'Please enter your username and password'; return; }
  if (u === DEMO_USER && p === DEMO_PASS) {
    sessionStorage.setItem('demoshop.user', u);
    window.location.href = 'dashboard.html';
  } else {
    err.textContent = 'Invalid username or password';
  }
}

const PRODUCTS = [
  { id: 1, name: 'Laptop Pro 14', price: 74999 },
  { id: 2, name: 'Laptop Air 13', price: 58999 },
  { id: 3, name: 'Wireless Mouse', price: 899 },
  { id: 4, name: 'USB-C Hub', price: 2499 },
];

function renderProducts(list) {
  const box = document.getElementById('productList');
  const summary = document.getElementById('resultSummary');
  box.innerHTML = '';
  list.forEach((p) => {
    const row = document.createElement('div');
    row.className = 'product';
    row.innerHTML = `<span class="product-name">${p.name} – ₹${p.price}</span>
      <button data-testid="add-to-cart-${p.id}" onclick="addToCart(${p.id})">Add to Cart</button>`;
    box.appendChild(row);
  });
  summary.textContent = list.length ? `${list.length} products found` : 'No products found';
}

function onSearch() {
  const q = document.getElementById('searchInput').value.trim().toLowerCase();
  renderProducts(PRODUCTS.filter((p) => p.name.toLowerCase().includes(q)));
}

function addToCart() {
  const el = document.getElementById('cartCount');
  el.textContent = String(Number(el.textContent) + 1);
}

function logout() {
  sessionStorage.removeItem('demoshop.user');
  window.location.href = 'login.html';
}
