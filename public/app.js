'use strict';

/* واجهة عربية RTL — SPA بسيطة من غير أي مكتبات خارجية. */

const appEl = document.getElementById('app');
const toastEl = document.getElementById('toast');

const ROLE_LABELS = { admin: 'مدير النظام', merchant: 'تاجر', marketer: 'مسوّق' };
const PRODUCT_STATUS = { active: 'نشط', paused: 'موقوف', draft: 'مسودة' };
const ORDER_STATUS = {
  new: 'جديد', confirmed: 'تم التأكيد', shipped: 'تم الشحن',
  delivered: 'تم التسليم', collected: 'تم التحصيل', cancelled: 'ملغي', returned: 'مرتجع',
};
const COMMISSION_STATUS = { earned: 'مستحقة', pending: 'متوقعة', void: 'لا عمولة' };
const WITHDRAWAL_STATUS = { pending: 'قيد المراجعة', approved: 'معتمد', paid: 'تم الصرف', rejected: 'مرفوض' };

let state = { user: null, view: 'overview', authTab: 'login' };

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

function money(value) {
  return `${Number(value || 0).toLocaleString('ar-EG', { maximumFractionDigits: 2 })} ج`;
}

function toast(message, isError = false) {
  toastEl.textContent = message;
  toastEl.className = isError ? 'show error' : 'show';
  setTimeout(() => { toastEl.className = ''; }, 3600);
}

async function api(path, options = {}) {
  const res = await fetch(path, {
    method: options.method || 'GET',
    headers: { 'Content-Type': 'application/json' },
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'حدث خطأ غير متوقع');
  return data;
}

function badge(text, kind = '') {
  return `<span class="badge ${kind}">${esc(text)}</span>`;
}

function orderBadge(status) {
  const kind = ['delivered', 'collected'].includes(status) ? 'ok'
    : ['cancelled', 'returned'].includes(status) ? 'bad'
    : status === 'new' ? 'warn' : '';
  return badge(ORDER_STATUS[status] || status, kind);
}

function commissionBadge(status) {
  const kind = status === 'earned' ? 'ok' : status === 'void' ? 'grey' : 'warn';
  return badge(COMMISSION_STATUS[status] || status, kind);
}

function commissionText(product) {
  if (product.pricingSource === 'merchant_rule') {
    return product.pricingMode === 'percent'
      ? `أقل من سعر المتجر بنسبة ${product.pricingValue}%`
      : `أقل من سعر المتجر بمبلغ ثابت ${money(product.pricingValue)}`;
  }
  return product.commissionType === 'percent'
    ? `${product.commissionValue}% من سعر البيع`
    : `${money(product.commissionValue)} للقطعة`;
}

/* ---------------- صفحة منتج عامة برابط تتبع ---------------- */
async function renderPublicProduct(productId, ref) {
  appEl.innerHTML = '<div class="public-order"><p class="muted">جارٍ تحميل المنتج…</p></div>';
  try {
    const { product, trackingCode } = await api(
      `/api/public/products/${encodeURIComponent(productId)}${ref ? `?ref=${encodeURIComponent(ref)}` : ''}`,
    );
    appEl.innerHTML = `
      <header class="topbar"><a class="logo" href="/">منصة <span>الأفليت</span></a></header>
      <main class="public-order">
        <div class="card">
          <p class="muted small">${esc(product.category || '')}</p>
          <h1>${esc(product.name)}</h1>
          <p>${esc(product.description || '')}</p>
          <p><strong style="font-size:1.5rem">${money(product.price)}</strong>
          ${product.comparePrice ? `<span class="muted" style="text-decoration:line-through">${money(product.comparePrice)}</span>` : ''}</p>
          ${trackingCode ? `<p class="small muted">طلبك هيتسجل بكود التتبع: <strong dir="ltr">${esc(trackingCode)}</strong></p>` : ''}
          <form id="public-order-form">
            <div class="field"><label for="po-name">الاسم</label><input id="po-name" name="customerName" required></div>
            <div class="form-row">
              <div class="field"><label for="po-phone">رقم الموبايل</label><input id="po-phone" name="customerPhone" required inputmode="tel"></div>
              <div class="field"><label for="po-qty">الكمية</label><input id="po-qty" name="quantity" type="number" min="1" value="1" required></div>
            </div>
            <div class="form-row">
              <div class="field"><label for="po-gov">المحافظة</label><input id="po-gov" name="governorate"></div>
              <div class="field"><label for="po-addr">العنوان</label><input id="po-addr" name="address"></div>
            </div>
            <button class="btn" type="submit" style="width:100%">تأكيد الطلب — الدفع عند الاستلام</button>
          </form>
          <div id="po-result"></div>
        </div>
      </main>`;
    document.getElementById('public-order-form').addEventListener('submit', async (event) => {
      event.preventDefault();
      const form = new FormData(event.target);
      try {
        const { order } = await api('/api/public/orders', {
          method: 'POST',
          body: {
            productId,
            trackingCode: trackingCode || ref || '',
            customerName: form.get('customerName'),
            customerPhone: form.get('customerPhone'),
            quantity: Number(form.get('quantity')),
            governorate: form.get('governorate'),
            address: form.get('address'),
          },
        });
        document.getElementById('po-result').innerHTML =
          `<p style="margin-top:1rem">${badge('تم استلام طلبك', 'ok')} رقم الطلب <strong dir="ltr">${esc(order.code)}</strong> — الإجمالي ${money(order.total)}</p>`;
        event.target.reset();
      } catch (err) {
        toast(err.message, true);
      }
    });
  } catch (err) {
    appEl.innerHTML = `<div class="public-order"><div class="card empty">${esc(err.message)}</div></div>`;
  }
}

/* ---------------- صفحة البداية + الدخول ---------------- */
function renderLanding() {
  const tab = state.authTab;
  appEl.innerHTML = `
    <header class="topbar">
      <a class="logo" href="/">منصة <span>الأفليت</span></a>
      <a class="btn btn-ghost btn-sm" href="#auth">تسجيل الدخول</a>
    </header>
    <section class="hero">
      <div class="hero-inner">
        <h1>التاجر يعرض منتجه، والمسوّق يبيع ويكسب عمولته</h1>
        <p>منصة واحدة تربط أصحاب المنتجات بالمسوّقين: روابط تتبع لكل مسوّق، طلبات بحالات واضحة، وعمولة تُحسب عند التسليم أو التحصيل وتُسحب من المحفظة.</p>
        <div class="hero-actions">
          <button class="btn btn-accent" data-auth-tab="register" data-role="marketer">ابدأ كمسوّق</button>
          <button class="btn btn-ghost" style="color:#fff;border-color:rgba(255,255,255,.5)" data-auth-tab="register" data-role="merchant">اعرض منتجك كتاجر</button>
        </div>
      </div>
    </section>
    <section class="section">
      <h2>إزاي بتشتغل؟</h2>
      <div class="grid grid-4" style="margin-top:1rem">
        <div class="card"><span class="step-num">1</span><h3>سجّل حسابك</h3><p class="muted">كتاجر عنده منتج أو كمسوّق عايز يبيع بالعمولة.</p></div>
        <div class="card"><span class="step-num">2</span><h3>اختار المنتج</h3><p class="muted">التاجر يحدد سعر البيع وعمولة المسوّق لكل منتج.</p></div>
        <div class="card"><span class="step-num">3</span><h3>شارك رابط التتبع</h3><p class="muted">كل مسوّق له رابط وكود خاص، والطلب بيتسجل باسمه تلقائيًا.</p></div>
        <div class="card"><span class="step-num">4</span><h3>استلم عمولتك</h3><p class="muted">العمولة تبقى مستحقة بعد التسليم أو التحصيل، وتطلب سحبها من محفظتك.</p></div>
      </div>
      <div class="grid grid-2" style="margin-top:1rem">
        <div class="card"><h3>للمسوّق</h3><p class="muted">بيع من غير مخزون ولا رأس مال. تابع طلباتك وعمولاتك المتوقعة والمستحقة من لوحة واحدة، واطلب السحب وقت ما رصيدك يسمح.</p></div>
        <div class="card"><h3>للتاجر</h3><p class="muted">وسّع مبيعاتك بشبكة مسوّقين من غير فريق مبيعات. حدّد العمولة لكل منتج، وتابع الطلبات وحالاتها لحظة بلحظة.</p></div>
      </div>
    </section>
    <section class="auth-wrap" id="auth">
      <div class="card">
        <div class="tabs">
          <button class="${tab === 'login' ? 'active' : ''}" data-auth-tab="login">تسجيل الدخول</button>
          <button class="${tab === 'register' ? 'active' : ''}" data-auth-tab="register">حساب جديد</button>
        </div>
        ${tab === 'login' ? `
          <form id="login-form">
            <div class="field"><label for="li-email">البريد الإلكتروني</label><input id="li-email" name="email" type="email" required autocomplete="email"></div>
            <div class="field"><label for="li-pass">كلمة المرور</label><input id="li-pass" name="password" type="password" required autocomplete="current-password"></div>
            <button class="btn" type="submit" style="width:100%">دخول</button>
          </form>
          <div class="demo-box">
            <strong>حسابات تجريبية (Demo)</strong>
            <p class="small muted">للتجربة فقط — التفاصيل في README. اضغط أي حساب للدخول فورًا:</p>
            <button class="btn btn-ghost btn-sm" data-demo="admin@demo.local|Admin123!">مدير النظام</button>
            <button class="btn btn-ghost btn-sm" data-demo="merchant@demo.local|Merchant123!">تاجر</button>
            <button class="btn btn-ghost btn-sm" data-demo="marketer@demo.local|Marketer123!">مسوّق</button>
          </div>` : `
          <form id="register-form">
            <div class="field"><label for="rg-name">الاسم</label><input id="rg-name" name="name" required autocomplete="name"></div>
            <div class="field"><label for="rg-email">البريد الإلكتروني</label><input id="rg-email" name="email" type="email" required autocomplete="email"></div>
            <div class="field"><label for="rg-pass">كلمة المرور (8 حروف على الأقل)</label><input id="rg-pass" name="password" type="password" required autocomplete="new-password"></div>
            <div class="field"><label for="rg-role">نوع الحساب</label>
              <select id="rg-role" name="role">
                <option value="marketer">مسوّق — أبيع بالعمولة</option>
                <option value="merchant">تاجر — عندي منتجات</option>
              </select>
            </div>
            <button class="btn" type="submit" style="width:100%">إنشاء الحساب</button>
          </form>`}
      </div>
    </section>
    <footer class="footer">نسخة MVP تجريبية — البيانات المعروضة تجريبية وليست مبيعات حقيقية.</footer>`;

  appEl.querySelectorAll('[data-auth-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.authTab = btn.dataset.authTab;
      renderLanding();
      document.getElementById('auth').scrollIntoView({ behavior: 'smooth' });
      if (btn.dataset.role) {
        const select = document.getElementById('rg-role');
        if (select) select.value = btn.dataset.role;
      }
    });
  });
  appEl.querySelectorAll('[data-demo]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const [email, password] = btn.dataset.demo.split('|');
      try {
        const { user } = await api('/api/auth/login', { method: 'POST', body: { email, password } });
        state.user = user; state.view = 'overview';
        renderDashboard();
      } catch (err) { toast(err.message, true); }
    });
  });
  const loginForm = document.getElementById('login-form');
  if (loginForm) loginForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = new FormData(event.target);
    try {
      const { user } = await api('/api/auth/login', {
        method: 'POST',
        body: { email: form.get('email'), password: form.get('password') },
      });
      state.user = user; state.view = 'overview';
      renderDashboard();
    } catch (err) { toast(err.message, true); }
  });
  const registerForm = document.getElementById('register-form');
  if (registerForm) registerForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = new FormData(event.target);
    try {
      const { user } = await api('/api/auth/register', {
        method: 'POST',
        body: {
          name: form.get('name'), email: form.get('email'),
          password: form.get('password'), role: form.get('role'),
        },
      });
      state.user = user; state.view = 'overview';
      toast('تم إنشاء حسابك بنجاح');
      renderDashboard();
    } catch (err) { toast(err.message, true); }
  });
}

/* ---------------- لوحة التحكم ---------------- */
function navItems() {
  const role = state.user.role;
  const items = [['overview', 'نظرة عامة'], ['products', role === 'marketer' ? 'كتالوج المنتجات' : 'المنتجات'], ['orders', 'الطلبات']];
  if (role === 'marketer') items.push(['wallet', 'المحفظة والسحب']);
  if (role === 'admin') items.push(['withdrawals', 'طلبات السحب'], ['users', 'المستخدمون']);
  if (role !== 'marketer') items.push(['integration', 'استيراد وربط الطلبات']);
  return items;
}

async function renderDashboard() {
  const user = state.user;
  appEl.innerHTML = `
    <div class="shell">
      <aside class="sidebar">
        <a class="logo" href="/">منصة <span>الأفليت</span></a>
        <div class="who">${esc(user.name)}<br>${esc(ROLE_LABELS[user.role] || user.role)}${user.trackingCode ? `<br>كود التتبع: <strong dir="ltr">${esc(user.trackingCode)}</strong>` : ''}</div>
        ${navItems().map(([view, label]) => `<button class="nav-btn ${state.view === view ? 'active' : ''}" data-view="${view}">${label}</button>`).join('')}
        <div class="spacer"></div>
        <button class="nav-btn" id="logout-btn">تسجيل الخروج</button>
      </aside>
      <main class="main" id="main"><p class="muted">جارٍ التحميل…</p></main>
    </div>`;
  appEl.querySelectorAll('[data-view]').forEach((btn) => {
    btn.addEventListener('click', () => { state.view = btn.dataset.view; renderDashboard(); });
  });
  document.getElementById('logout-btn').addEventListener('click', async () => {
    await api('/api/auth/logout', { method: 'POST', body: {} }).catch(() => {});
    state.user = null;
    renderLanding();
  });
  const main = document.getElementById('main');
  try {
    if (state.view === 'overview') await viewOverview(main);
    else if (state.view === 'products') await viewProducts(main);
    else if (state.view === 'orders') await viewOrders(main);
    else if (state.view === 'wallet') await viewWallet(main);
    else if (state.view === 'withdrawals') await viewWithdrawals(main);
    else if (state.view === 'users') await viewUsers(main);
    else if (state.view === 'integration') viewIntegration(main);
  } catch (err) {
    main.innerHTML = `<div class="card empty">${esc(err.message)}</div>`;
  }
}

async function viewOverview(main) {
  const d = await api('/api/dashboard');
  const cards = [
    ['إجمالي الطلبات', d.ordersCount],
    ['مبيعات مسلّمة/محصّلة', money(d.deliveredSales)],
    ['المنتجات', d.productsCount],
    ['طلبات جديدة', d.ordersByStatus.new || 0],
  ];
  if (d.wallet) {
    cards.push(['عمولات مستحقة', money(d.wallet.earned)], ['متاح للسحب', money(d.wallet.withdrawable)], ['عمولات متوقعة', money(d.wallet.pending)]);
  }
  if (d.earnedCommissions !== undefined) cards.push(['عمولات مستحقة للمسوّقين', money(d.earnedCommissions)]);
  if (d.usersCount !== undefined) {
    cards.push(['المستخدمون', d.usersCount], ['التجار', d.merchantsCount], ['المسوّقون', d.marketersCount], ['سحوبات معلّقة', d.pendingWithdrawals]);
  }
  main.innerHTML = `
    <div class="main-head"><h1>نظرة عامة</h1>${badge(ROLE_LABELS[state.user.role])}</div>
    <div class="grid grid-4">
      ${cards.map(([label, value]) => `<div class="card stat"><div class="value">${esc(value)}</div><div class="label">${esc(label)}</div></div>`).join('')}
    </div>
    <div class="card" style="margin-top:1rem">
      <h3>الطلبات حسب الحالة</h3>
      <p>${Object.entries(ORDER_STATUS).map(([key, label]) => `${orderBadge(key)} ${esc(label)}: <strong>${d.ordersByStatus[key] || 0}</strong>`).join(' &nbsp;·&nbsp; ')}</p>
      <p class="muted small">العمولة تبقى «متوقعة» لحد التسليم أو التحصيل، وبعدها تبقى «مستحقة» وقابلة للسحب. الملغي والمرتجع لا يولّد عمولة.</p>
    </div>`;
}

async function viewProducts(main) {
  const role = state.user.role;
  const [{ products }, usersData, pricingData] = await Promise.all([
    api('/api/products'),
    role === 'admin' ? api('/api/users') : Promise.resolve({ users: [] }),
    role === 'merchant' ? api('/api/merchant/pricing') : Promise.resolve(null),
  ]);
  const pricingRule = pricingData ? pricingData.pricingRule : null;
  const merchants = usersData.users.filter((u) => u.role === 'merchant');
  const canEdit = role === 'merchant' || role === 'admin';

  main.innerHTML = `
    <div class="main-head"><h1>${role === 'marketer' ? 'كتالوج المنتجات' : 'المنتجات'}</h1></div>
    ${role === 'merchant' && pricingRule ? `
    <div class="card" style="margin-bottom:1rem">
      <h3>تسعير المسوّق — أنت اللي بتحدده</h3>
      <p class="muted small">سعر العميل يفضل سعر المتجر، وسعر المسوّق أقل منه بالنسبة أو المبلغ اللي تختاره، والفرق هو عمولة المسوّق. القاعدة دي بتسري على منتجاتك المستوردة من EasyOrders في الطلبات الجديدة.</p>
      <form id="pricing-form">
        <div class="form-row">
          <div class="field"><label>طريقة التسعير</label>
            <select name="mode">
              <option value="percent" ${pricingRule.mode === 'percent' ? 'selected' : ''}>نسبة أقل من سعر المتجر %</option>
              <option value="fixed_amount" ${pricingRule.mode === 'fixed_amount' ? 'selected' : ''}>مبلغ ثابت أقل من سعر المتجر (ج)</option>
            </select></div>
          <div class="field"><label>القيمة</label><input name="value" type="number" min="0" step="0.01" value="${esc(pricingRule.value)}" required></div>
        </div>
        <button class="btn" type="submit">حفظ تسعير المسوّق</button>
        <span class="muted small">الحالي: ${pricingRule.mode === 'percent' ? `نسبة ${esc(pricingRule.value)}%` : `مبلغ ثابت ${money(pricingRule.value)}`}</span>
      </form>
    </div>` : ''}
    ${canEdit ? `
    <div class="card" style="margin-bottom:1rem">
      <h3>إضافة منتج</h3>
      <form id="product-form">
        <div class="form-row">
          <div class="field"><label>اسم المنتج</label><input name="name" required></div>
          <div class="field"><label>التصنيف</label><input name="category" placeholder="أزياء / منزل / جمال…"></div>
          ${role === 'admin' ? `<div class="field"><label>التاجر</label><select name="merchantId" required>${merchants.map((m) => `<option value="${esc(m.id)}">${esc(m.name)}</option>`).join('')}</select></div>` : ''}
        </div>
        <div class="field"><label>الوصف</label><textarea name="description" rows="2"></textarea></div>
        <div class="form-row">
          <div class="field"><label>سعر البيع (ج)</label><input name="price" type="number" min="1" step="0.01" required></div>
          <div class="field"><label>السعر قبل الخصم (اختياري)</label><input name="comparePrice" type="number" min="0" step="0.01"></div>
          <div class="field"><label>نوع العمولة</label><select name="commissionType"><option value="fixed">مبلغ ثابت للقطعة</option><option value="percent">نسبة من سعر البيع</option></select></div>
          <div class="field"><label>قيمة العمولة</label><input name="commissionValue" type="number" min="0" step="0.01" required></div>
          <div class="field"><label>الحالة</label><select name="status"><option value="active">نشط</option><option value="paused">موقوف</option><option value="draft">مسودة</option></select></div>
          <div class="field"><label>المخزون (اختياري)</label><input name="stock" type="number" min="0"></div>
        </div>
        <button class="btn" type="submit">حفظ المنتج</button>
      </form>
    </div>` : '<p class="muted">اختر منتجًا وانسخ رابط التتبع الخاص بك، وشاركه — أي طلب منه هيتسجل باسمك.</p>'}
    <div class="grid grid-3">
      ${products.length ? products.map((p) => `
        <article class="card product-card">
          <div>${badge(p.category || 'عام', 'grey')} ${canEdit ? badge(PRODUCT_STATUS[p.status] || p.status, p.status === 'active' ? 'ok' : 'warn') : ''}</div>
          <h3>${esc(p.name)}</h3>
          <p class="muted small">${esc(p.description || '')}</p>
          <div><span class="price">${money(p.price)}</span> ${p.comparePrice ? `<span class="compare">${money(p.comparePrice)}</span>` : ''}</div>
          <p class="small">سعر المتجر: <strong>${money(p.storePrice ?? p.price)}</strong><br>
          سعر المسوّق: <strong>${money(p.marketerPrice)}</strong> · عمولته: <strong>${money(p.commissionPerUnit)}</strong><br>
          <span class="muted">${esc(commissionText(p))}</span>${p.merchantName ? `<br><span class="muted">التاجر: ${esc(p.merchantName)}</span>` : ''}</p>
          ${role === 'marketer' ? `
            <div class="link-box"><code>${esc(`${location.origin}/p/${p.id}?ref=${state.user.trackingCode}`)}</code>
            <button class="btn btn-sm" data-copy="${esc(`${location.origin}/p/${p.id}?ref=${state.user.trackingCode}`)}">نسخ الرابط</button></div>` : ''}
          <div style="display:flex;gap:.5rem;flex-wrap:wrap">
            <button class="btn btn-accent btn-sm" data-creatives="${esc(p.id)}">الكريتيفز — صور وفيديوهات كل الألوان</button>
          </div>
          <div id="creatives-${esc(p.id)}"></div>
          ${canEdit ? `
            <div style="display:flex;gap:.5rem;flex-wrap:wrap">
              <button class="btn btn-ghost btn-sm" data-toggle-product="${esc(p.id)}" data-status="${p.status === 'active' ? 'paused' : 'active'}">${p.status === 'active' ? 'إيقاف' : 'تفعيل'}</button>
              <button class="btn btn-ghost btn-sm" data-delete-product="${esc(p.id)}">حذف</button>
            </div>` : ''}
        </article>`).join('') : '<div class="card empty">لا توجد منتجات بعد.</div>'}
    </div>`;

  const pricingForm = document.getElementById('pricing-form');
  if (pricingForm) pricingForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(event.target).entries());
    data.value = Number(data.value);
    try {
      await api('/api/merchant/pricing', { method: 'PATCH', body: data });
      toast('تم حفظ تسعير المسوّق');
      renderDashboard();
    } catch (err) { toast(err.message, true); }
  });
  const form = document.getElementById('product-form');
  if (form) form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(event.target).entries());
    ['price', 'commissionValue'].forEach((k) => { data[k] = Number(data[k]); });
    if (data.comparePrice === '') delete data.comparePrice; else data.comparePrice = Number(data.comparePrice);
    if (data.stock === '') delete data.stock; else data.stock = Number(data.stock);
    try {
      await api('/api/products', { method: 'POST', body: data });
      toast('تم حفظ المنتج');
      renderDashboard();
    } catch (err) { toast(err.message, true); }
  });
  main.querySelectorAll('[data-copy]').forEach((btn) => btn.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(btn.dataset.copy); toast('تم نسخ رابط التتبع'); }
    catch { toast('انسخ الرابط يدويًا من المربع', true); }
  }));
  main.querySelectorAll('[data-toggle-product]').forEach((btn) => btn.addEventListener('click', async () => {
    try {
      await api(`/api/products/${btn.dataset.toggleProduct}`, { method: 'PATCH', body: { status: btn.dataset.status } });
      renderDashboard();
    } catch (err) { toast(err.message, true); }
  }));
  main.querySelectorAll('[data-creatives]').forEach((btn) => btn.addEventListener('click', async () => {
    const productId = btn.dataset.creatives;
    const panel = document.getElementById(`creatives-${productId}`);
    if (panel.innerHTML) { panel.innerHTML = ''; return; }
    panel.innerHTML = '<p class="muted small">جارٍ تحميل الكريتيفز…</p>';
    try {
      const data = await api(`/api/products/${productId}/creatives`);
      const groups = Object.entries(data.byColor);
      panel.innerHTML = `
        <div style="border-top:1px solid var(--line);padding-top:.75rem;margin-top:.5rem">
          <p class="small"><strong>ألوان المنتج:</strong> ${data.colors.length ? data.colors.map(esc).join('، ') : 'غير مسجلة'}</p>
          ${data.creatives.length ? `
            <p><a class="btn btn-sm" href="/api/products/${esc(productId)}/creatives.zip">تنزيل كل الكريتيفز ZIP (كل الألوان)</a></p>
            ${groups.map(([color, items]) => `
              <h4 style="margin:.6rem 0 .3rem">${esc(color)} (${items.length})
                <a class="small" href="/api/products/${esc(productId)}/creatives.zip?color=${encodeURIComponent(color)}">تنزيل اللون ده ZIP</a></h4>
              <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(110px,1fr));gap:.5rem">
                ${items.map((c) => `
                  <figure style="margin:0">
                    ${c.type === 'video'
                      ? `<video src="${esc(c.url)}" controls preload="metadata" style="width:100%;border-radius:10px"></video>`
                      : `<img src="${esc(c.url)}" alt="${esc(c.title)}" loading="lazy" style="width:100%;border-radius:10px">`}
                    <figcaption class="small">${esc(c.title)}<br>
                      <a href="${esc(c.url)}" download target="_blank" rel="noopener">تنزيل</a>
                      ${canEdit ? `· <button class="btn btn-ghost btn-sm" data-delete-creative="${esc(c.id)}">حذف</button>` : ''}
                    </figcaption>
                  </figure>`).join('')}
              </div>`).join('')}`
            : '<p class="muted small">لا توجد كريتيفز بعد لهذا المنتج.</p>'}
          ${canEdit ? `
            <form data-creative-form="${esc(productId)}" style="margin-top:.75rem">
              <strong class="small">إضافة كريتيف (التاجر)</strong>
              <div class="form-row">
                <div class="field"><label>اللون</label><input name="color" list="colors-${esc(productId)}" placeholder="مثال: نبيتي">
                  <datalist id="colors-${esc(productId)}">${data.colors.map((c) => `<option value="${esc(c)}">`).join('')}</datalist></div>
                <div class="field"><label>النوع</label><select name="type"><option value="image">صورة</option><option value="video">فيديو</option></select></div>
                <div class="field"><label>العنوان</label><input name="title" placeholder="مثال: فيديو اللون النبيتي"></div>
              </div>
              <div class="field"><label>رابط الملف https</label><input name="url" dir="ltr" required placeholder="https://..."></div>
              <button class="btn btn-sm" type="submit">إضافة الكريتيف</button>
            </form>` : ''}
        </div>`;
      panel.querySelectorAll('[data-delete-creative]').forEach((delBtn) => delBtn.addEventListener('click', async () => {
        try {
          await api(`/api/creatives/${delBtn.dataset.deleteCreative}`, { method: 'DELETE' });
          toast('تم حذف الكريتيف');
          panel.innerHTML = '';
          btn.click();
        } catch (err) { toast(err.message, true); }
      }));
      const creativeForm = panel.querySelector('[data-creative-form]');
      if (creativeForm) creativeForm.addEventListener('submit', async (event) => {
        event.preventDefault();
        const formData = Object.fromEntries(new FormData(event.target).entries());
        try {
          await api(`/api/products/${productId}/creatives`, { method: 'POST', body: formData });
          toast('تمت إضافة الكريتيف');
          panel.innerHTML = '';
          btn.click();
        } catch (err) { toast(err.message, true); }
      });
    } catch (err) {
      panel.innerHTML = `<p class="small">${esc(err.message)}</p>`;
    }
  }));
  main.querySelectorAll('[data-delete-product]').forEach((btn) => btn.addEventListener('click', async () => {
    if (!confirm('حذف المنتج؟ لو له طلبات هيتوقف بدل الحذف.')) return;
    try {
      const result = await api(`/api/products/${btn.dataset.deleteProduct}`, { method: 'DELETE' });
      toast(result.message || 'تم حذف المنتج');
      renderDashboard();
    } catch (err) { toast(err.message, true); }
  }));
}

async function viewOrders(main) {
  const role = state.user.role;
  const [{ orders }, { products }] = await Promise.all([api('/api/orders'), api('/api/products')]);
  const canChangeStatus = role === 'merchant' || role === 'admin';
  main.innerHTML = `
    <div class="main-head"><h1>الطلبات</h1></div>
    <div class="card" style="margin-bottom:1rem">
      <h3>تسجيل طلب يدوي</h3>
      <form id="order-form">
        <div class="form-row">
          <div class="field"><label>المنتج</label>
            <select name="productId" required>${products.map((p) => `<option value="${esc(p.id)}">${esc(p.name)} — ${money(p.price)}</option>`).join('')}</select></div>
          <div class="field"><label>اسم العميل</label><input name="customerName" required></div>
          <div class="field"><label>موبايل العميل</label><input name="customerPhone" required inputmode="tel"></div>
          <div class="field"><label>الكمية</label><input name="quantity" type="number" min="1" value="1" required></div>
        </div>
        <div class="form-row">
          <div class="field"><label>المحافظة</label><input name="governorate"></div>
          <div class="field"><label>العنوان</label><input name="address"></div>
          ${role !== 'marketer' ? '<div class="field"><label>كود تتبع المسوّق (اختياري)</label><input name="trackingCode" dir="ltr" placeholder="MKT-XXXXXX"></div>' : ''}
        </div>
        <button class="btn" type="submit">تسجيل الطلب</button>
        ${role === 'marketer' ? '<span class="muted small">الطلب هيتسجل باسمك تلقائيًا.</span>' : ''}
      </form>
    </div>
    <div class="table-wrap"><table>
      <thead><tr><th>الطلب</th><th>المنتج / العميل</th><th>الإجمالي</th><th>المسوّق / العمولة</th><th>الحالة</th>${canChangeStatus ? '<th>تغيير الحالة</th>' : ''}</tr></thead>
      <tbody>
      ${orders.length ? orders.map((o) => `
        <tr>
          <td><strong dir="ltr">${esc(o.code)}</strong><br><span class="muted small">${esc(new Date(o.createdAt).toLocaleDateString('ar-EG'))} · ${esc(o.source)}</span></td>
          <td>${esc(o.productName)} × ${esc(o.quantity)}<br><span class="muted small">${esc(o.customerName)} — ${esc(o.customerPhone)}${o.governorate ? ` — ${esc(o.governorate)}` : ''}</span></td>
          <td>${money(o.total)}</td>
          <td>${o.marketerName ? `${esc(o.marketerName)}<br>${money(o.commissionAmount)} ${commissionBadge(o.commissionStatus)}` : '<span class="muted">بدون مسوّق</span>'}</td>
          <td>${orderBadge(o.status)}</td>
          ${canChangeStatus ? `<td><select data-order-status="${esc(o.id)}">
            ${Object.entries(ORDER_STATUS).map(([key, label]) => `<option value="${key}" ${key === o.status ? 'selected' : ''}>${label}</option>`).join('')}
          </select></td>` : ''}
        </tr>`).join('') : `<tr><td colspan="6" class="empty">لا توجد طلبات بعد.</td></tr>`}
      </tbody>
    </table></div>`;

  document.getElementById('order-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(event.target).entries());
    data.quantity = Number(data.quantity);
    try {
      await api('/api/orders', { method: 'POST', body: data });
      toast('تم تسجيل الطلب');
      renderDashboard();
    } catch (err) { toast(err.message, true); }
  });
  main.querySelectorAll('[data-order-status]').forEach((select) => select.addEventListener('change', async () => {
    try {
      await api(`/api/orders/${select.dataset.orderStatus}/status`, { method: 'PATCH', body: { status: select.value } });
      toast('تم تحديث حالة الطلب');
      renderDashboard();
    } catch (err) { toast(err.message, true); renderDashboard(); }
  }));
}

async function viewWallet(main) {
  const { wallet, commissions, withdrawals } = await api('/api/wallet');
  main.innerHTML = `
    <div class="main-head"><h1>المحفظة والسحب</h1>${badge(`كودك: ${state.user.trackingCode}`, 'grey')}</div>
    <div class="grid grid-4">
      <div class="card stat"><div class="value">${money(wallet.withdrawable)}</div><div class="label">متاح للسحب الآن</div></div>
      <div class="card stat"><div class="value">${money(wallet.earned)}</div><div class="label">عمولات مستحقة</div></div>
      <div class="card stat"><div class="value">${money(wallet.pending)}</div><div class="label">عمولات متوقعة</div></div>
      <div class="card stat"><div class="value">${money(wallet.paidOut)}</div><div class="label">تم صرفه</div></div>
    </div>
    <div class="card" style="margin:1rem 0">
      <h3>طلب سحب</h3>
      <form id="withdraw-form">
        <div class="form-row">
          <div class="field"><label>المبلغ (ج)</label><input name="amount" type="number" min="1" step="0.01" required></div>
          <div class="field"><label>طريقة السحب</label>
            <select name="method"><option>محفظة موبايل</option><option>إنستاباي</option><option>تحويل بنكي</option></select></div>
          <div class="field"><label>بيانات الحساب / الرقم</label><input name="accountDetails" required></div>
        </div>
        <button class="btn" type="submit" ${wallet.withdrawable <= 0 ? 'disabled' : ''}>إرسال طلب السحب</button>
        ${wallet.withdrawable <= 0 ? '<span class="muted small">لا يوجد رصيد متاح للسحب حاليًا.</span>' : ''}
      </form>
    </div>
    <h2>طلبات السحب</h2>
    <div class="table-wrap" style="margin-bottom:1rem"><table>
      <thead><tr><th>المبلغ</th><th>الطريقة</th><th>الحالة</th><th>التاريخ</th></tr></thead>
      <tbody>${withdrawals.length ? withdrawals.map((w) => `
        <tr><td>${money(w.amount)}</td><td>${esc(w.method)}<br><span class="muted small" dir="ltr">${esc(w.accountDetails)}</span></td>
        <td>${badge(WITHDRAWAL_STATUS[w.status] || w.status, w.status === 'paid' ? 'ok' : w.status === 'rejected' ? 'bad' : 'warn')}</td>
        <td>${esc(new Date(w.createdAt).toLocaleDateString('ar-EG'))}</td></tr>`).join('')
        : '<tr><td colspan="4" class="empty">لا توجد طلبات سحب بعد.</td></tr>'}</tbody>
    </table></div>
    <h2>عمولاتي</h2>
    <div class="table-wrap"><table>
      <thead><tr><th>الطلب</th><th>المنتج</th><th>العمولة</th><th>حالة الطلب</th><th>حالة العمولة</th></tr></thead>
      <tbody>${commissions.length ? commissions.map((o) => `
        <tr><td dir="ltr">${esc(o.code)}</td><td>${esc(o.productName)}</td><td>${money(o.commissionAmount)}</td>
        <td>${orderBadge(o.status)}</td><td>${commissionBadge(o.commissionStatus)}</td></tr>`).join('')
        : '<tr><td colspan="5" class="empty">لا توجد عمولات بعد — شارك رابط تتبعك وابدأ البيع.</td></tr>'}</tbody>
    </table></div>`;

  document.getElementById('withdraw-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(event.target).entries());
    data.amount = Number(data.amount);
    try {
      await api('/api/withdrawals', { method: 'POST', body: data });
      toast('تم إرسال طلب السحب');
      renderDashboard();
    } catch (err) { toast(err.message, true); }
  });
}

async function viewWithdrawals(main) {
  const { withdrawals } = await api('/api/withdrawals');
  main.innerHTML = `
    <div class="main-head"><h1>طلبات السحب</h1></div>
    <div class="table-wrap"><table>
      <thead><tr><th>المسوّق</th><th>المبلغ</th><th>الطريقة / الحساب</th><th>الحالة</th><th>إجراء</th></tr></thead>
      <tbody>${withdrawals.length ? withdrawals.map((w) => `
        <tr><td>${esc(w.marketerName || '')}</td><td>${money(w.amount)}</td>
        <td>${esc(w.method)}<br><span class="muted small" dir="ltr">${esc(w.accountDetails)}</span></td>
        <td>${badge(WITHDRAWAL_STATUS[w.status] || w.status, w.status === 'paid' ? 'ok' : w.status === 'rejected' ? 'bad' : 'warn')}</td>
        <td>${['pending', 'approved'].includes(w.status) ? `
          ${w.status === 'pending' ? `<button class="btn btn-ghost btn-sm" data-withdrawal="${esc(w.id)}" data-status="approved">اعتماد</button>` : ''}
          <button class="btn btn-sm" data-withdrawal="${esc(w.id)}" data-status="paid">تم الصرف</button>
          <button class="btn btn-danger btn-sm" data-withdrawal="${esc(w.id)}" data-status="rejected">رفض</button>` : '<span class="muted">—</span>'}
        </td></tr>`).join('') : '<tr><td colspan="5" class="empty">لا توجد طلبات سحب.</td></tr>'}</tbody>
    </table></div>`;
  main.querySelectorAll('[data-withdrawal]').forEach((btn) => btn.addEventListener('click', async () => {
    try {
      await api(`/api/withdrawals/${btn.dataset.withdrawal}`, { method: 'PATCH', body: { status: btn.dataset.status } });
      toast('تم تحديث طلب السحب');
      renderDashboard();
    } catch (err) { toast(err.message, true); }
  }));
}

async function viewUsers(main) {
  const { users } = await api('/api/users');
  main.innerHTML = `
    <div class="main-head"><h1>المستخدمون</h1></div>
    <div class="table-wrap"><table>
      <thead><tr><th>الاسم</th><th>البريد</th><th>الدور</th><th>كود التتبع</th><th>الحالة</th><th>إجراء</th></tr></thead>
      <tbody>${users.map((u) => `
        <tr><td>${esc(u.name)}</td><td dir="ltr">${esc(u.email)}</td><td>${esc(ROLE_LABELS[u.role] || u.role)}</td>
        <td dir="ltr">${esc(u.trackingCode || '—')}</td>
        <td>${badge(u.status === 'active' ? 'نشط' : 'موقوف', u.status === 'active' ? 'ok' : 'bad')}</td>
        <td><button class="btn btn-ghost btn-sm" data-user-toggle="${esc(u.id)}" data-status="${u.status === 'active' ? 'disabled' : 'active'}">${u.status === 'active' ? 'إيقاف' : 'تفعيل'}</button></td></tr>`).join('')}
      </tbody>
    </table></div>`;
  main.querySelectorAll('[data-user-toggle]').forEach((btn) => btn.addEventListener('click', async () => {
    try {
      await api(`/api/users/${btn.dataset.userToggle}`, { method: 'PATCH', body: { status: btn.dataset.status } });
      renderDashboard();
    } catch (err) { toast(err.message, true); }
  }));
}

async function viewIntegration(main) {
  const role = state.user.role;
  const integration = role === 'merchant'
    ? await api('/api/merchant/integrations/easyorders').catch(() => ({ connected: false }))
    : null;
  main.innerHTML = `
    <div class="main-head"><h1>ربط المتجر واستيراد المنتجات والطلبات</h1></div>
    ${role === 'merchant' ? `
    <div class="card" style="margin-bottom:1rem">
      <h3>اربط متجرك بـ EasyOrders API وضيف منتجاتك تلقائيًا</h3>
      ${integration.connected ? `
        <p>${badge('متصل', 'ok')} المفتاح المحفوظ: <code dir="ltr">${esc(integration.maskedKey)}</code>
        · منتجات مستوردة: <strong>${esc(integration.productCount)}</strong>
        ${integration.lastSyncAt ? `· آخر مزامنة: ${esc(new Date(integration.lastSyncAt).toLocaleString('ar-EG'))}` : ''}</p>
        <div style="display:flex;gap:.5rem;flex-wrap:wrap">
          <button class="btn" id="eo-sync">مزامنة المنتجات دلوقتي</button>
          <button class="btn btn-ghost" id="eo-disconnect">فصل الربط</button>
        </div>` : `
        <p class="muted">لو أنت تاجر جديد، اربط موقعك على EasyOrders بمفتاح API وهنسحب كل منتجاتك بأسعارها وألوانها وصورها تلقائيًا، وسعر المسوّق يتحسب بقاعدة التسعير اللي تحددها في صفحة المنتجات.</p>
        <h4>تعليمات إنشاء مفتاح API من حسابك في EasyOrders</h4>
        <ol class="muted" style="line-height:1.9">
          <li>افتح لوحة تحكم متجرك في EasyOrders وسجّل دخولك.</li>
          <li>روح <strong>إعدادات الحساب (Account Settings)</strong> ثم <strong dir="ltr">Public API</strong>.</li>
          <li>اضغط <strong dir="ltr">Create New API Key</strong> وسمّي المفتاح اسمًا واضحًا مثل «نظام الأفليت».</li>
          <li>فعّل صلاحية <code dir="ltr">products:read</code> على الأقل (ويفضل معها <code dir="ltr">categories:read</code>). مش محتاج أي صلاحية كتابة أو حذف.</li>
          <li>انسخ المفتاح فورًا — EasyOrders بيعرضه مرة واحدة بس — والصقه في الخانة اللي تحت.</li>
          <li>اضغط «ربط واستيراد المنتجات»، وهنسحب منتجاتك على طول. المفتاح بيتحفظ مشفرًا ومش بيظهر تاني إلا آخر 4 أرقام منه.</li>
        </ol>
        <form id="eo-connect-form">
          <div class="field"><label>مفتاح EasyOrders API الخاص بموقعك</label>
            <input name="apiKey" type="password" dir="ltr" required autocomplete="off" placeholder="الصق المفتاح هنا"></div>
          <button class="btn" type="submit">ربط واستيراد المنتجات</button>
        </form>`}
      <p class="muted small">ما تبعتش مفتاح API لأي حد في شات أو رسالة — الصقه هنا بس، وتقدر تفصل الربط أو تلغي المفتاح من EasyOrders في أي وقت.</p>
    </div>` : ''}
    <div class="card" style="margin-bottom:1rem">
      <h3>حالة ربط طلبات EasyOrders</h3>
      <p>${badge('غير مفعّل في الـ MVP', 'warn')}</p>
      <p class="muted">ربط المنتجات بالـ API شغال من البطاقة اللي فوق. أما مزامنة الطلبات تلقائيًا فبنيتها جاهزة (ويب هوك محمي بسر ومنع تكرار) لكنها لسه غير مفعّلة.</p>
    </div>
    <div class="card" style="margin-bottom:1rem">
      <h3>استيراد منتجات (JSON من EasyOrders API)</h3>
      <p class="muted small">الصق مصفوفة منتجات بصيغة EasyOrders. سعر المتجر هو sale_price إن وجد، وسعر المسوّق يتحسب بقاعدة التسعير اللي التاجر محددها في صفحة المنتجات. إعادة الاستيراد بنفس externalId بتحدّث المنتج بدل تكراره.</p>
      <form id="import-products-form">
        <div class="field"><textarea name="payload" rows="7" dir="ltr" style="text-align:left">[{"externalId":"EO-PROD-1","name":"منتج من المتجر","price":1200,"salePrice":949,"slug":"product-slug","thumb":""}]</textarea></div>
        <button class="btn" type="submit">استيراد المنتجات</button>
      </form>
      <pre id="import-products-result" dir="ltr" style="text-align:left;white-space:pre-wrap"></pre>
    </div>
    <div class="card">
      <h3>استيراد طلبات يدوي (JSON)</h3>
      <p class="muted small">الصق مصفوفة طلبات. كل طلب يحتاج productId واسم وموبايل العميل، واختياريًا trackingCode وحالة وexternalId (التكرار بنفس الرقم الخارجي بيتم تجاهله).</p>
      <form id="import-form">
        <div class="field"><textarea name="payload" rows="9" dir="ltr" style="text-align:left">[{"externalId":"EXT-1","productId":"p_bag","trackingCode":"DEMO-MKT-1","status":"delivered","customerName":"عميل تجريبي","customerPhone":"01000000000","quantity":1,"governorate":"القاهرة"}]</textarea></div>
        <button class="btn" type="submit">استيراد</button>
      </form>
      <pre id="import-result" dir="ltr" style="text-align:left;white-space:pre-wrap"></pre>
    </div>`;
  const connectForm = document.getElementById('eo-connect-form');
  if (connectForm) connectForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const apiKey = new FormData(event.target).get('apiKey');
    try {
      const result = await api('/api/merchant/integrations/easyorders/connect', { method: 'POST', body: { apiKey } });
      toast(`تم الربط واستيراد ${result.imported} منتج جديد وتحديث ${result.updated}`);
      renderDashboard();
    } catch (err) { toast(err.message, true); }
  });
  const syncBtn = document.getElementById('eo-sync');
  if (syncBtn) syncBtn.addEventListener('click', async () => {
    try {
      const result = await api('/api/merchant/integrations/easyorders/sync', { method: 'POST', body: {} });
      toast(`تمت المزامنة: ${result.imported} جديد و${result.updated} محدّث`);
      renderDashboard();
    } catch (err) { toast(err.message, true); }
  });
  const disconnectBtn = document.getElementById('eo-disconnect');
  if (disconnectBtn) disconnectBtn.addEventListener('click', async () => {
    try {
      await api('/api/merchant/integrations/easyorders', { method: 'DELETE' });
      toast('تم فصل ربط EasyOrders — منتجاتك المستوردة لسه موجودة');
      renderDashboard();
    } catch (err) { toast(err.message, true); }
  });
  document.getElementById('import-products-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const raw = new FormData(event.target).get('payload');
    try {
      const products = JSON.parse(raw);
      const result = await api('/api/import/products', { method: 'POST', body: { products } });
      document.getElementById('import-products-result').textContent =
        `imported=${result.imported} updated=${result.updated} pricing=${JSON.stringify(result.pricingRule)}`;
      toast('تم استيراد المنتجات — شوفها في صفحة المنتجات');
    } catch (err) { toast(err.message, true); }
  });
  document.getElementById('import-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const raw = new FormData(event.target).get('payload');
    try {
      const orders = JSON.parse(raw);
      const result = await api('/api/import/orders', { method: 'POST', body: { orders } });
      document.getElementById('import-result').textContent = JSON.stringify(result, null, 2);
      toast('تم الاستيراد — راجع النتيجة');
    } catch (err) { toast(err.message, true); }
  });
}

/* ---------------- الإقلاع ---------------- */
(async function boot() {
  const publicMatch = location.pathname.match(/^\/p\/(.+)$/);
  if (publicMatch) {
    const ref = new URLSearchParams(location.search).get('ref');
    await renderPublicProduct(decodeURIComponent(publicMatch[1]), ref);
    return;
  }
  try {
    const { user } = await api('/api/me');
    state.user = user;
    renderDashboard();
  } catch {
    renderLanding();
  }
})();
