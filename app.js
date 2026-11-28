/* LAMHA customer app. Every number shown comes from the server; prices are never computed or trusted client-side. */
const st = { tab: 'home', seg: 'cards', authMode: 'login', me: null, shop: { service: 'gift_cards', cats: null, cat: null, offers: null, q: '', err: '', nav: [], show: 24, cache: {} }, sh: { link: '', cart: null, items: [], q: {}, quote: null, err: '' }, wallet: null, orders: null, tickets: null, ofilter: 'all', accSub: null };
const VER = { unverified: 'غير موثق', pending: 'قيد المراجعة', verified: 'موثق', rejected: 'مرفوض' };
const head = () => `<div class="hl"><img src="logo.png" alt="لمحة LAMHA" data-notr="1"><span class="lg">${langBtn()}<button class="bell" data-a="notifs" aria-label="الإشعارات">${ic('bell')}</button></span></div>`;
const authHead = () => `<div class="lh"><span class="ib"></span><img src="logo.png" alt="لمحة LAMHA" data-notr="1"><span class="ib"></span></div>`;
const tbar = (title, a, k) => `<div class="tt"><div class="tl2">${a ? `<button class="bk" data-a="${a}" data-k="${k || ''}" aria-label="رجوع">${ic('back')}</button>` : ''}<b>${title}</b></div><button class="bell dkb" data-a="notifs" aria-label="الإشعارات">${ic('bell')}</button></div>`;
const wr = () => RT.wallet || RT.default || 0;
const topUsd = () => { const v = $('#ta').value.trim(); if (!wr()) return v; const n = Number(v); return Number.isFinite(n) && n > 0 ? (Math.round((n / wr()) * 100) / 100).toFixed(2) : v; };
const mS = (n) => mny(n, st.shop.service), mSh = (n) => mny(n, 'shein'), mW = (n) => mny(n, 'wallet');
const nm = () => st.me?.profile?.full_name || (st.me?.email || '').split('@')[0] || '';
const artOf = (c) => c.image ? `<img class="th art" src="${esc(c.image)}" alt="" data-n="${esc(c.name)}" referrerpolicy="no-referrer">` : `<div class="th art fallback ini" style="--h:${(c.name.charCodeAt(0) * 47) % 360}">${esc(c.name.trim().charAt(0).toUpperCase())}</div>`;
const catCard = (c) => `<button class="pcd" data-a="${c.has_children ? 'catopen' : 'cat'}" data-id="${esc(c.id)}">${artOf(c)}<span class="pi"><span class="pn" dir="auto">${esc(c.name)}</span><span class="pp"><b>${c.has_children ? 'الأقسام' : 'عرض العروض'}</b><i>${ic(c.has_children ? 'grid' : 'chev')}</i></span></span></button>`;
const segBar = (items, cur, a) => `<div class="seg">${items.map(([k, n]) => `<button class="${cur === k ? 'on' : ''}" data-a="${a}" data-k="${k}">${n}</button>`).join('')}</div>`;

function authView() {
  const m = st.authMode; const title = { login: 'تسجيل الدخول', signup: 'إنشاء حساب', forgot: 'استعادة كلمة المرور' }[m];
  return `<div class="authhero"><img src="logo.png" alt="لمحة LAMHA" data-notr="1"><p>كل ما تحتاجه في لمحة واحدة</p></div>
  <div class="authcard">${m !== 'forgot' ? `<div class="seg a2"><button class="${m === 'login' ? 'on' : ''}" data-a="mode" data-m="login">تسجيل الدخول</button><button class="${m === 'signup' ? 'on' : ''}" data-a="mode" data-m="signup">إنشاء حساب</button></div>` : `<div class="authtt">${title}</div>`}
  <label class="fld"><span>البريد الإلكتروني</span><input id="em" type="email" autocomplete="email" dir="ltr"></label>
  ${m !== 'forgot' ? `<label class="fld"><span>كلمة المرور</span><input id="pw" type="password" autocomplete="${m === 'login' ? 'current-password' : 'new-password'}" dir="ltr"></label>` : ''}
  <button class="cta" data-a="authgo">${title}</button><div class="authlinks">${m === 'login' ? '<button data-a="mode" data-m="forgot">نسيت كلمة المرور</button>' : m === 'forgot' ? '<button data-a="mode" data-m="login">لدي حساب</button>' : ''}</div></div>`;
}
async function loadMe() { try { st.me = await api('/me'); } catch { st.me = null; } }

/* ---------- shop ---------- */
async function loadCats(force) {
  const s = st.shop; s.cat = null; s.offers = null; s.err = ''; s.nav = []; s.show = 24; const c = s.cache[s.service];
  if (c && !force && Date.now() - c.t < 60000) { s.cats = c.items; paint(); return; }
  s.cats = null; paint();
  try { const r = await api('/shop/categories?service=' + s.service); s.cats = r.items; s.total = r.total; s.cache[s.service] = { t: Date.now(), items: r.items }; } catch (e) { s.err = errMsg(e); s.cats = []; }
  paint();
}
async function loadOffers(id) { const s = st.shop; s.cat = id; s.offers = null; paint(); try { const r = await api(`/shop/offers?service=${s.service}&id=${encodeURIComponent(id)}`); s.offers = r.offers; s.fields = r.fields || []; } catch (e) { s.err = errMsg(e); s.offers = []; } paint(); }
function homeView() {
  const s = st.shop, w = st.wallet, g = st.seg; const all = s.cats || []; const byId = new Map(all.map((c) => [c.id, c]));
  const nav = s.nav.filter((id) => byId.has(id)); const parent = nav.length ? nav[nav.length - 1] : null; const qq = s.q.trim().toLowerCase();
  const shown = qq ? all.filter((c) => (c.name + ' ' + c.id).toLowerCase().includes(qq)) : all.filter((c) => (c.parent || null) === parent);
  const offerRow = (o) => `<div class="row"><div class="g"><b>${esc(o.name)}</b><div class="mut">${o.available ? (o.stock != null ? 'متوفر: ' + o.stock : 'متوفر') : 'نفد المخزون'}</div></div><div style="text-align:left"><b>${mS(o.price_usd)}</b><br><button class="btn s" data-a="buy" data-id="${esc(o.id)}" ${o.available ? '' : 'disabled'}>شراء</button></div></div>`;
  let body = '';
  if (s.err) body = `<div class="note">${esc(s.err)}</div>`;
  else if (s.cat != null) body = `<button class="crumb" data-a="catback">${ic('back')}<b>${esc(byId.get(s.cat)?.name || '')}</b></button>` + (s.offers == null ? '<div class="skg"><i></i><i></i></div>' : s.offers.length ? s.offers.map(offerRow).join('') : '<div class="empty">لا توجد باقات نشطة لهذه الفئة الآن.<br>جرّب فئة بديلة من نفس اللعبة (مثل manual أو reserve) بالرجوع للقائمة.</div>');
  else if (s.cats == null) body = '<div class="skg"><i></i><i></i><i></i><i></i></div>';
  else if (!shown.length) body = `<div class="empty big"><span class="ei">${ic('stack')}</span><b>${qq ? 'لا توجد نتائج' : 'لا توجد منتجات حالياً'}</b>${qq ? '' : '<span class="mut">جرّب قسماً آخر أو عد لاحقاً</span>'}</div>`;
  else body = `${parent && !qq ? `<button class="crumb" data-a="navback">${ic('back')}<b>${esc(byId.get(parent).name)}</b></button>` : ''}<div class="grid2">${shown.slice(0, s.show).map((c) => catCard(c)).join('')}</div>${shown.length > s.show ? `<button class="btn o w" style="margin-top:12px" data-a="more">عرض المزيد (${shown.length - s.show})</button>` : ''}`;
  const qa = (k, n, i, on) => `<button class="${on ? 'on' : ''}" data-a="${k === 'shein' ? 'tab' : 'seg'}" data-k="${k}"><span>${i === 'S' ? '<b class="sl">S</b>' : ic(i)}</span>${n}</button>`;
  return `<div class="hero2">${head()}<div class="hi"><span>أهلاً بك</span><b>${esc(nm())}</b></div>
  <div class="bal"><div class="bt"><div><small>رصيد المحفظة</small><h2>${w ? mW(w.balance) : '…'}</h2></div><div class="ey">${ic('wallet')}</div></div>
  <div class="bb"><button class="b1" data-a="tab" data-k="wallet">${ic('bolt')} شحن الرصيد</button><button class="b2" data-a="tab" data-k="wallet">${ic('stack')} السجل</button></div></div></div>
  <div class="bd"><div class="qa">${qa('cards', 'هدايا', 'gift', g === 'cards')}${qa('games', 'ألعاب', 'game', g === 'games')}${qa('shein', 'SHEIN', 'S', false)}<button data-a="tab" data-k="more"><span>${ic('grid')}</span>خدمات</button></div>
  ${s.cat == null ? `<label class="sr w">${ic('search')}<input id="sq" placeholder="ابحث عن منتج أو خدمة…" value="${esc(s.q)}"></label><div class="sh"><b>${g === 'games' ? 'شحن الألعاب' : 'بطاقات الهدايا'}</b>${s.cats ? `<span class="mut">${shown.length}</span>` : ''}</div>` : ''}${body}</div>`;
}
function sheinView() { return `${tbar('SHEIN')}<div class="bd">${sheinBody()}</div>`; }
function buyModal(o) {
  const key = uuid(); const max = Math.max(1, Math.min(o.max || 100, o.stock ?? 100)); const min = o.min || 1; const direct = st.shop.service === 'top_ups'; const c = (st.shop.cats || []).find((x) => x.id === st.shop.cat);
  modal(`<i class="grab"></i><div class="bh2">${c ? artOf(c) : ''}<div class="g"><h3>${esc(o.name)}</h3><small class="mut">${c ? esc(c.name) : ''}</small></div><button class="bk" data-a="close" aria-label="إغلاق">${ic('x')}</button></div>
  ${direct ? `<div class="lb">بيانات اللاعب</div>${(st.shop.fields || []).map((f) => `<label class="fld"><span>${esc(f.label)}</span><input class="pf" data-k="${esc(f.key)}" maxlength="100" autocomplete="off" dir="ltr"></label>`).join('')}<div class="mut" style="margin-bottom:12px">تأكد من صحة البيانات: لا يمكن تعديلها بعد التأكيد.</div>`
    : `<div class="qr"><b>الكمية</b><div class="stp"><button data-a="bqm" aria-label="−">−</button><input id="bq" type="number" inputmode="numeric" min="${min}" max="${max}" value="${min}"><button data-a="bqp" aria-label="+">+</button></div></div>`}
  <div class="sum"><div><small>${direct ? 'السعر' : 'الإجمالي'}</small><h4 id="bt">${mS(o.price_usd * (direct ? 1 : min))}</h4></div><div class="rem"><small>رصيد محفظتك</small><b>${st.wallet ? mW(st.wallet.balance) : '—'}</b></div></div>
  <div class="mut" style="margin-bottom:10px">يُخصم من رصيد محفظتك. السعر النهائي يؤكده الخادم.</div><button class="cta" data-a="buygo" data-id="${esc(o.id)}" data-key="${key}">${ic('bolt', 20, 2.2)} تأكيد الشراء</button>`);
  if (!direct) { const bq = $('#bq'); const upd = () => { $('#bt').textContent = mS(o.price_usd * (Number(bq.value) || 0)); }; bq.addEventListener('input', upd); H.bqm = () => { bq.value = Math.max(min, (Number(bq.value) || min) - 1); upd(); }; H.bqp = () => { bq.value = Math.min(max, (Number(bq.value) || min) + 1); upd(); }; }
}

/* ---------- SHEIN ---------- */
function sheinBody() {
  const s = st.sh; const step = s.quote ? 3 : s.cart ? 2 : 1; const cl = (n) => (step > n ? 'on' : step === n ? 'cur' : '');
  let h = `<div class="stps"><div class="d ${cl(1)}"><i>${ic('link', 14, 2.4)}</i><span>الرابط</span></div><u class="${step > 1 ? 'on' : ''}"></u><div class="d ${cl(2)}"><i>${ic('cart', 14, 2.4)}</i><span>السلة</span></div><u class="${step > 2 ? 'on' : ''}"></u><div class="d ${cl(3)}"><i>3</i><span>التأكيد</span></div></div>
  <div class="note">أسعار SHEIN لقطة من السلة وقت القراءة وغير مضمونة. السعر النهائي يُؤكَّد قبل الطلب، ولا يمكن تعديل الطلب بعد دفع العربون.</div>
  <label class="lnk">${ic('link')}<input id="shl" dir="ltr" value="${esc(s.link)}" placeholder="https://onelink.shein.com/..." aria-label="أدخل رابط سلة مشتريات SHEIN"><button class="pst" data-a="paste">لصق</button></label><button class="btn w rd" data-a="shcart">قراءة السلة</button>`;
  if (s.err) h += `<div class="err">${esc(s.err)}</div>`;
  if (s.cart) {
    h += `<div class="sec">${esc(s.cart.title || 'السلة')}</div>`;
    h += s.items.map((i) => { const q = s.q[i.key] || 0; return `<div class="shc">${i.image ? `<img class="th im" src="${esc(i.image)}" alt="" referrerpolicy="no-referrer">` : '<div class="th im"></div>'}<div class="g"><b>${esc(i.name)}</b><div class="mut">${esc(i.attr)}</div>
      ${i.unitUsdCents != null ? `<div><b>${mSh(i.unitUsdCents / 100)}</b> ${i.savingsUsdCents ? `<s class="mut">${mSh(i.originalUsdCents / 100)}</s> <span class="tag ok">وفّر ${mSh(i.savingsUsdCents / 100)} (${esc(i.discountPercent)}%)</span>` : ''}</div>` : '<div class="mut">لا يتوفر سعر بالدولار</div>'}
      ${i.orderable ? `<div class="q" style="margin-top:6px"><button data-a="qm" data-k="${esc(i.key)}">−</button><b>${q}</b><button data-a="qp" data-k="${esc(i.key)}">+</button></div>` : `<span class="tag bad">${i.orderableReason === 'sold_out' ? 'نفد' : i.orderableReason === 'unavailable' ? 'غير متوفر' : 'غير قابل للطلب'}</span>`}</div></div>`; }).join('');
    h += `<button class="btn w rd" data-a="shquote">احسب الإجمالي</button>`;
  }
  if (s.quote) { const t = s.quote; const pc = t.total > 0 ? Math.min(100, Math.round((t.deposit / t.total) * 100)) : 0;
    h += `<div class="inv"><div class="qh">تفاصيل الطلب</div>${t.items.map((i) => `<div class="kv"><span>${esc(i.name)} ×${i.qty}</span><b>${mSh(i.unit_price * i.qty)}</b></div>`).join('')}
    <div class="kv"><span>الشحن</span><b>${mSh(t.shipping)}</b></div><div class="kv"><span>الرسوم</span><b>${mSh(t.fees)}</b></div><div class="kv t"><span>الإجمالي</span><b>${mSh(t.total)}</b></div></div>
    <div class="split"><div class="bar"><i style="width:${pc}%"></i></div><div class="sp"><div><small>العربون المطلوب الآن</small><b>${mSh(t.deposit)}</b></div><div><small>المتبقي عند الاستلام</small><b class="mu">${mSh(t.remaining)}</b></div></div></div>
    <div class="mut" style="margin:10px 4px">إلغاء الطلب قبل الشراء: العربون غير مسترد. عند فشل الطلب يُعاد العربون لمحفظتك تلقائياً.</div><button class="cta" data-a="shorder" data-key="${uuid()}">${ic('bolt', 20, 2.2)} تأكيد الطلب ودفع العربون من المحفظة</button>`; }
  return h;
}
const quantities = () => Object.fromEntries(Object.entries(st.sh.q).filter(([, v]) => v > 0));

/* ---------- wallet / orders / account ---------- */
async function loadWallet() { st.walletErr = false; try { st.wallet = await api('/wallet'); } catch (e) { st.walletErr = true; if (e.error !== 'session_expired') toast(errMsg(e), true); } paint(); }
function walletView() {
  const w = st.wallet; const KIND = { deposit: 'إيداع', debit: 'خصم', refund: 'استرداد' }; const L = typeof locale === 'function' ? locale() : 'ar';
  const dayLbl = (iso) => { const d = new Date(iso), n = new Date(), y = new Date(n - 864e5); const k = (x) => x.toDateString(); return k(d) === k(n) ? 'اليوم' : k(d) === k(y) ? 'أمس' : d.toLocaleDateString(L, { dateStyle: 'medium' }); };
  let last = ''; const rows = w ? w.transactions.map((t) => { const dn = t.kind === 'debit'; const dl = dayLbl(t.created_at); const hd = dl !== last ? `<div class="dy">${dl}</div>` : ''; last = dl;
    return `${hd}<div class="txr"><i class="${dn ? 'dn' : 'up'}">${ic(dn ? 'down' : 'up', 20, 2.2)}</i><div class="g"><b>${KIND[t.kind] || t.kind}</b><small>${new Date(t.created_at).toLocaleTimeString(L, { timeStyle: 'short' })}</small></div><span class="${dn ? 'neg' : 'pos'}" dir="ltr">${dn ? '−' : '+'}${mW(t.amount)}</span></div>`; }).join('') : '';
  return `<div class="hero2 s2"><div class="tt l"><div class="tl2"><button class="bk w" data-a="tab" data-k="home" aria-label="رجوع">${ic('back')}</button><b>المحفظة</b></div><button class="bell" data-a="notifs" aria-label="الإشعارات">${ic('bell')}</button></div>
  <div class="bal"><div class="bt"><div><small>رصيدك الحالي</small><h2>${w ? mW(w.balance) : '…'}</h2></div><div class="ey">${ic('wallet')}</div></div>
  <label class="amt"><span>${wr() ? 'مبلغ الشحن (د.ل)' : 'مبلغ الشحن (USD)'}</span><input id="ta" inputmode="decimal" dir="ltr" placeholder="${wr() ? '100' : '10.00'}"></label><div class="mut2" id="tah"></div>
  <div class="qs">${(wr() ? [50, 100, 250, 500] : [10, 25, 50, 100]).map((v) => `<button data-a="chip" data-v="${v}">${wr() ? v : v + '$'}</button>`).join('')}</div><button class="b1 full" data-a="topup">${ic('bolt', 18, 2.2)} شحن المحفظة عبر Ezone Pay</button></div></div>
  <div class="bd"><div class="mut" style="margin:0 4px 8px">يُضاف الرصيد تلقائياً فقط بعد تأكيد الدفع من Ezone Pay، وليس بمجرد العودة للموقع.</div>
  ${st.walletErr && !w ? '<div class="retry"><button class="btn o" data-a="reload">إعادة المحاولة</button></div>' : ''}${w ? (w.transactions.length ? rows : '<div class="empty">لا توجد عمليات</div>') : ''}</div>`;
}
async function loadOrders() { st.ordersErr = false; try { st.orders = await api('/orders'); } catch (e) { st.ordersErr = true; if (e.error !== 'session_expired') toast(errMsg(e), true); } paint(); }
function ordersView() {
  const o = st.orders; const f = st.ofilter; const list = o ? o.filter((r) => f === 'all' || (f === 'shein' ? r.service === 'shein' : r.service !== 'shein')) : [];
  const IDX = { pending_payment: 0, paid: 1, processing: 2, completed: 3 }; const STEPS = ['تم الدفع', 'قيد التنفيذ', 'مكتمل'];
  const card = (r) => { const ix = IDX[r.status]; const tl = ix != null && ix < 3 ? `<div class="otl">${STEPS.map((n, i) => `${i ? `<u class="${ix > i ? 'dn' : ''}"></u>` : ''}<div class="s ${ix > i + 1 ? 'dn' : ix === i + 1 ? 'cu' : ''}"><i></i><small>${n}</small></div>`).join('')}</div>` : '';
    return `<button class="oc" data-a="ord" data-n="${r.number}"><span class="oh"><span class="ot ${r.service === 'shein' ? 'sh' : ''}">${r.service === 'shein' ? '<b class="sl">S</b>' : ic('game', 24)}</span><span class="g"><b>طلب #${r.number}</b><small>${fmtDate(r.created_at)} · ${mny(r.total_usd, r.service)}</small><small><bdi>${esc(r.order_items?.map((i) => i.name + ' ×' + i.qty).join('، ') || '')}</bdi></small></span>${stTag(r.status)}</span>${tl}</button>`; };
  return `${tbar('طلباتي')}${segBar([['all', 'جميع الطلبات'], ['cards', 'كروت الألعاب'], ['shein', 'SHEIN']], f, 'ofilter')}<div class="bd">${o ? (list.length ? list.map(card).join('') : `<div class="empty big"><span class="ei">${ic('stack')}</span><b>لا توجد طلبات بعد</b></div>`) : (st.ordersErr ? '<div class="retry"><div class="mut">تعذّر التحميل</div><button class="btn o" data-a="reload">إعادة المحاولة</button></div>' : '<div class="skg"><i></i><i></i><i></i></div>')}</div>`;
}
async function orderModal(n) {
  try {
    const o = await api('/orders/' + n); const M = (v) => mny(v, o.service); const sh = o.service === 'shein';
    const items = o.order_items.reduce((a, i) => a + i.unit_price * i.qty, 0); const extra = Math.max(0, Math.round((o.total_usd - items) * 100) / 100);
    const inv = sh ? `<div class="qb"><div class="qh">فاتورة الطلب</div>${o.order_items.map((i) => `<div class="kv"><span>${esc(i.name)} ×${i.qty}</span><span>${M(i.unit_price * i.qty)}</span></div>`).join('')}
      <div class="kv"><span>إجمالي المنتجات</span><span>${M(items)}</span></div><div class="kv"><span>الشحن والرسوم</span><span>${M(extra)}</span></div><div class="kv t"><span>الإجمالي</span><span>${M(o.total_usd)}</span></div>
      <div class="kv"><span>المدفوع (العربون)</span><b>${M(o.paid_usd)}</b></div><div class="kv"><span>المتبقي عند الاستلام</span><b>${M(o.remaining_usd || 0)}</b></div></div>`
      : `<div class="box"><div class="kv"><span>الإجمالي</span><b>${M(o.total_usd)}</b></div><div class="kv"><span>المدفوع</span><b>${M(o.paid_usd)}</b></div></div><div class="sec">المنتجات</div>${o.order_items.map((i) => `<div class="kv"><span>${esc(i.name)} ×${i.qty}</span><span>${M(i.unit_price * i.qty)}</span></div>`).join('')}`;
    modal(`<h3>طلب #${o.number}<button data-a="close">${ic('x')}</button></h3><div class="box"><div class="kv"><span>الحالة</span>${stTag(o.status)}</div><div class="kv"><span>التاريخ</span><span>${fmtDate(o.created_at)}</span></div></div>${inv}
    <div class="sec">مراحل الطلب</div><div class="tl">${o.order_status_history.map((h, n, a) => `<div class="st ${n === a.length - 1 ? 'cur' : ''}"><i></i><span>${(STATUS[h.status] || [h.status])[0]}</span><span class="mut">${fmtDate(h.created_at)}</span></div>`).join('')}</div>
    ${o.status === 'completed' && !sh ? `<button class="btn w" style="margin-top:12px" data-a="codes" data-n="${o.number}">عرض الأكواد</button><div id="codes"></div>` : ''}
    <button class="btn o w" style="margin-top:10px" data-a="ticket" data-n="${o.number}">تقديم شكوى على هذا الطلب</button>`);
  } catch (e) { toast(errMsg(e), true); }
}
async function loadAcc() { await loadMe(); try { st.tickets = await api('/support'); } catch { st.tickets = []; } paint(); }
function accView() {
  const m = st.me; const v = m?.profile?.verification_status || 'unverified'; const sub = st.accSub;
  const nm = m?.profile?.full_name || (m?.email || '').split('@')[0];
  if (sub === 'profile') return `${tbar('البيانات الشخصية', 'accback')}<div class="pg"><div class="box"><div class="kv"><span>البريد</span><span dir="ltr">${esc(m?.email)}</span></div><div class="kv"><span>تأكيد البريد</span><span>${m?.confirmed ? 'مؤكد' : '<b style="color:var(--bad)">غير مؤكد (تحقق من بريدك)</b>'}</span></div></div>
  <label class="fld"><span>الاسم الكامل (مطلوب للدفع)</span><input id="pn" value="${esc(m?.profile?.full_name || '')}" maxlength="80"></label><label class="fld"><span>رقم الهاتف (مثال: +218911234567)</span><input id="pp" dir="ltr" inputmode="tel" value="${esc(m?.profile?.phone || '')}"></label><button class="btn w" data-a="psave">حفظ البيانات</button></div>`;
  if (sub === 'settings') return `${tbar('إعدادات الحساب', 'accback')}<div class="pg"><div class="box"><div class="kv"><span>اللغة</span>${langBtn().replace('<button', '<button class="btn o s"')}</div></div>${m?.staff ? '<a class="btn o w" style="text-decoration:none" href="admin.html">لوحة الإدارة</a>' : ''}</div>`;
  if (sub === 'security') return `${tbar('الأمان والتحقق', 'accback')}<div class="pg"><div class="box"><div class="kv"><span>التوثيق</span><span class="tag ${v === 'verified' ? 'ok' : v === 'rejected' ? 'bad' : ''}">${VER[v]}</span></div></div>
  ${['unverified', 'rejected'].includes(v) ? `<label class="fld"><span>رفع وثيقة التوثيق (JPG/PNG/PDF حتى 5MB)</span><input id="vf" type="file" accept="image/jpeg,image/png,application/pdf"></label><button class="btn w" data-a="vup">إرسال للمراجعة</button>` : ''}</div>`;
  if (sub === 'support') return `${tbar('الدعم الفني والشكاوى', 'accback')}<div class="pg"><label class="fld"><span>الموضوع</span><input id="ts" maxlength="120"></label><label class="fld"><span>التفاصيل</span><textarea id="tb" rows="3" maxlength="2000"></textarea></label><button class="btn w" data-a="tsend">إرسال</button>
  ${(st.tickets || []).map((t) => `<div class="row" style="margin-top:8px"><div class="g"><b>${esc(t.subject)}</b><div class="mut">${fmtDate(t.created_at)}</div></div><span class="tag">${t.status === 'open' ? 'مفتوحة' : 'مغلقة'}</span></div>`).join('')}</div>`;
  const items = [['profile', 'البيانات الشخصية', 'user'], ['settings', 'إعدادات الحساب', 'gear'], ['security', 'الأمان والتحقق', 'shield'], ['support', 'الدعم الفني والشكاوى', 'help']];
  return `${tbar('حسابي')}<div class="pg"><div class="pf2"><span class="av">${ic('user')}</span><div class="g"><b>${esc(nm)}</b><div class="mut" dir="ltr" style="text-align:start">${esc(m?.email)}</div><span class="tag ${v === 'verified' ? 'ok' : ''}" style="margin-top:6px;display:inline-block">${VER[v]}</span></div></div><button class="wsc" data-a="tab" data-k="wallet"><span class="mi">${ic('wallet')}</span><span class="g">رصيد المحفظة</span><b>${st.wallet ? mW(st.wallet.balance) : '—'}</b></button>
  <div class="menu">${items.map(([k, n, i]) => `<button data-a="accsub" data-k="${k}"><span class="mi">${ic(i)}</span><span class="g">${n}</span><span class="ch">${ic('chev')}</span></button>`).join('')}<button data-a="about"><span class="mi">${ic('info')}</span><span class="g">حول منصة لمحة</span><span class="ch">${ic('chev')}</span></button></div>
  <button class="lo" data-a="logout">تسجيل الخروج ${ic('logout')}</button></div>`;
}

/* ---------- shell ---------- */
function paint() {
  if (!S) { $('#nav').innerHTML = ''; $('#app').innerHTML = authView(); return; }
  const v = { home: homeView, shein: sheinView, wallet: walletView, orders: ordersView, acc: accView, more: xsView }[st.tab];
  const ae = document.activeElement; const keep = ae?.id; const val = ae?.value; const sel = ae?.selectionStart; $('#app').innerHTML = v();
  const D = ([k, n, i]) => `<button class="dk ${st.tab === k ? 'on' : ''}" data-a="tab" data-k="${k}" aria-label="${n}">${ic(i, 22, st.tab === k ? 2.2 : 1.8)}<b>${n}</b></button>`;
  $('#nav').innerHTML = `<div class="dockw"><div class="dock">${D(['home', 'الرئيسية', 'home'])}${D(['shein', 'SHEIN', 'bag'])}<button class="fab ${st.tab === 'wallet' ? 'on' : ''}" data-a="tab" data-k="wallet" aria-label="المحفظة">${ic('bolt', 26, 2.2)}</button>${D(['orders', 'طلباتي', 'box'])}${D(['acc', 'حسابي', 'user'])}</div></div>`;
  if (keep && $('#' + keep) && val != null && $('#' + keep).type !== 'file') { const el = $('#' + keep); el.value = val; el.focus(); try { if (sel != null) el.setSelectionRange(sel, sel); } catch { /* not a text input */ } }
}
function go(k) { st.tab = k; closeM(); paint(); if (k === 'home' && !st.shop.cats) loadCats(); if (k === 'home' || k === 'wallet' || (k === 'acc' && !st.wallet)) loadWallet(); if (k === 'orders') loadOrders(); if (k === 'more') xsLoad(); if (k === 'acc') loadAcc(); }

const H = {
  lang: () => setLang(nextLang()), reload: () => go(st.tab),
  ovclose: (b, e) => { if (e.target === b) closeM(); }, close: closeM, tab: (b) => { st.accSub = null; go(b.dataset.k); }, mode: (b) => { st.authMode = b.dataset.m; paint(); },
  authgo: (b) => guard(b, async () => {
    const em = $('#em').value.trim(), pw = $('#pw')?.value || ''; if (!em) return toast('أدخل البريد', true);
    if (st.authMode === 'forgot') { await auth.recover(em); return toast('إن كان البريد مسجلاً سيصلك رابط الاستعادة'); }
    if (pw.length < 8) return toast('كلمة المرور 8 أحرف على الأقل', true);
    if (st.authMode === 'signup') { const d = await auth.signup(em, pw); if (!d.access_token) { st.authMode = 'login'; paint(); return toast('تم إنشاء الحساب. أكّد بريدك ثم سجّل الدخول'); } setSession(d); } else await auth.login(em, pw);
    await loadMe(); go('home');
  }),
  psave: (b) => guard(b, async () => { await api('/profile', { method: 'PATCH', body: { full_name: $('#pn').value, phone: $('#pp').value.trim() } }); toast('تم الحفظ'); loadAcc(); }),
  logout: async () => { await auth.logout(); st.me = null; st.accSub = null; closeM(); paint(); },
  cat: (b) => loadOffers(b.dataset.id), catback: () => { st.shop.cat = null; st.shop.offers = null; paint(); },
  buy: (b) => { const o = st.shop.offers.find((x) => x.id === b.dataset.id); if (o) buyModal(o); },
  buygo: (b) => guard(b, async () => {
    const o = st.shop.offers.find((x) => x.id === b.dataset.id); const sv = st.shop.service;
    let body;
    if (sv === 'top_ups') { const fields = {}; for (const i of document.querySelectorAll('.pf')) { if (!i.value.trim()) return toast('أكمل بيانات اللاعب', true); fields[i.dataset.k] = i.value.trim(); } body = { service: sv, category_id: st.shop.cat, offer_id: o.id, fields, idempotency_key: b.dataset.key }; }
    else body = { service: sv, quantity: Number($('#bq').value), idempotency_key: b.dataset.key, category_id: st.shop.cat, card_id: o.id };
    const r = await api('/orders', { method: 'POST', body }); closeM(); toast(r.note === 'under_review' ? 'الطلب قيد المراجعة من الإدارة' : 'تم إنشاء الطلب'); go('orders');
  }),
  shcart: (b) => guard(b, async () => { const s = st.sh; s.link = $('#shl').value.trim(); s.err = ''; s.quote = null; s.q = {}; try { const r = await api('/shein/cart', { method: 'POST', body: { link: s.link } }); s.cart = r.cart; s.items = r.items; } catch (e) { s.err = errMsg(e); s.cart = null; } paint(); }),
  qp: (b) => { const q = st.sh.q; q[b.dataset.k] = Math.min(100, (q[b.dataset.k] || 0) + 1); st.sh.quote = null; paint(); }, qm: (b) => { const q = st.sh.q; q[b.dataset.k] = Math.max(0, (q[b.dataset.k] || 0) - 1); st.sh.quote = null; paint(); },
  shquote: (b) => guard(b, async () => { st.sh.quote = await api('/shein/quote', { method: 'POST', body: { link: st.sh.link, quantities: quantities() } }); paint(); }),
  shorder: (b) => guard(b, async () => {
    try { const r = await api('/shein/order', { method: 'POST', body: { link: st.sh.link, quantities: quantities(), expected_total: st.sh.quote.total, idempotency_key: b.dataset.key } }); toast('تم استلام العربون. طلب #' + r.number); st.sh = { link: '', cart: null, items: [], q: {}, quote: null, err: '' }; go('orders'); }
    catch (e) { if (e.error === 'price_changed') { st.sh.quote = null; paint(); } throw e; }
  }),
  topup: (b) => guard(b, async () => { const r = await api('/wallet/topup', { method: 'POST', body: { amount: topUsd(), return_url: location.origin + location.pathname } }); location.href = r.url; }),
  ord: (b) => orderModal(b.dataset.n), ofilter: (b) => { st.ofilter = b.dataset.k; paint(); },
  accsub: (b) => { st.accSub = b.dataset.k; paint(); window.scrollTo(0, 0); }, accback: () => { st.accSub = null; paint(); },
  soon: () => toast('هذا القسم قريباً'),
  seg: (b) => { st.seg = b.dataset.k; st.shop.service = st.seg === 'games' ? 'top_ups' : 'gift_cards'; st.shop.q = ''; loadCats(); },
  catopen: (b) => { st.shop.nav.push(b.dataset.id); st.shop.show = 24; st.shop.q = ''; paint(); window.scrollTo(0, 0); },
  navback: () => { st.shop.nav.pop(); st.shop.show = 24; paint(); },
  more: () => { st.shop.show += 24; paint(); },
  chip: (b) => { const i = $('#ta'); i.value = b.dataset.v; i.dispatchEvent(new Event('input', { bubbles: true })); },
  paste: async () => { try { const t = (await navigator.clipboard.readText() || '').trim(); if (!t) return toast('الحافظة فارغة', true); $('#shl').value = t; st.sh.link = t; } catch { toast('تعذّر اللصق، الصق الرابط يدوياً', true); } },
  about: () => modal(`<h3>حول منصة لمحة<button data-a="close">${ic('x')}</button></h3><div class="box"><b>كل ما تحتاجه في لمحة واحدة</b><div class="mut" style="margin-top:6px">منصة لشراء بطاقات الهدايا وشحن الألعاب وطلبات SHEIN، مع محفظة تشحنها عبر Ezone Pay.</div></div>`),
  menu: () => modal(`<h3>القائمة<button data-a="close">${ic('x')}</button></h3><div class="menu"><button data-a="menugo" data-k="support"><span class="mi">${ic('help')}</span><span class="g">الدعم الفني والشكاوى</span><span class="ch">${ic('chev')}</span></button><button data-a="about"><span class="mi">${ic('info')}</span><span class="g">حول منصة لمحة</span><span class="ch">${ic('chev')}</span></button></div><button class="lo" data-a="logout">تسجيل الخروج ${ic('logout')}</button>`),
  menugo: (b) => { closeM(); st.accSub = b.dataset.k; go('acc'); },
  codes: (b) => guard(b, async () => { const r = await api(`/orders/${b.dataset.n}/codes`); const l = Array.isArray(r.codes) ? r.codes : r.codes == null ? [] : [r.codes]; $('#codes').innerHTML = l.length ? l.map((c) => `<div class="code">${esc(typeof c === 'string' ? c : JSON.stringify(c))}</div>`).join('') : '<div class="mut">لا توجد أكواد (تسليم مباشر)</div>'; }),
  ticket: (b) => { closeM(); st.pendingOrder = b.dataset.n; st.accSub = 'support'; go('acc'); toast('اكتب الشكوى أدناه (طلب #' + b.dataset.n + ')'); },
  tsend: (b) => guard(b, async () => { await api('/support', { method: 'POST', body: { subject: $('#ts').value, body: $('#tb').value, order_number: st.pendingOrder || undefined } }); st.pendingOrder = null; toast('تم إرسال الشكوى'); loadAcc(); }),
  vup: (b) => guard(b, async () => { const f = $('#vf').files[0]; if (!f) return toast('اختر ملفاً', true); await api('/verification', { method: 'POST', raw: await f.arrayBuffer(), type: f.type }); toast('تم الإرسال للمراجعة'); loadAcc(); }),
  notifs: () => guard(null, async () => { const l = await api('/notifications'); modal(`<h3>الإشعارات<button data-a="close">${ic('x')}</button></h3>${l.length ? l.map((n) => `<div class="row"><div class="g"><b>${esc(n.title)}</b>${n.read ? '' : ' <span>•</span>'}<div class="mut"><span>${esc(n.body || '')}</span> · ${fmtDate(n.created_at)}</div></div></div>`).join('') : '<div class="empty">لا توجد إشعارات</div>'}`); api('/notifications', { method: 'POST' }).catch(() => {}); }),
};
/* ===== extra services: global products, temporary numbers, rentals ===== */
const XS = { seg: 'prod', prods: null, cat: null, rent: null, mine: null, rentals: null, q: '', svc: '', country: '', rid: '', days: '', draft: null, err: '', t: null };
const XS_ST = { waiting: ['بانتظار الكود', 'pg'], code_received: ['وصل الكود', 'ok'], expired: ['منتهي', ''], refunded: ['مسترد', ''], cancelled: ['ملغي', ''] };
const XS_ASK = { telegram_username: 'اسم مستخدم تيليجرام', quantity: 'الكمية', months: 'عدد الأشهر', steamLogin: 'اسم دخول Steam', invite_url: 'رابط الدعوة (https)', amount: 'المبلغ', currency: 'العملة', region: 'المنطقة' };
const xsMny = (n) => mny(n, 'sms');
async function xsLoad(silent) {
  clearTimeout(XS.t); XS.err = '';
  try {
    if (XS.seg === 'prod' && !XS.prods) XS.prods = (await api('/routed/products')).items || [];
    else if (XS.seg === 'num' && !XS.cat) XS.cat = await api('/sms/catalog');
    else if (XS.seg === 'rent' && !XS.rent) XS.rent = (await api('/rental/catalog')).items || [];
    else if (XS.seg === 'mine') [XS.mine, XS.rentals] = await Promise.all([api('/sms/orders'), api('/rental/orders')]);
  } catch (e) { if (e.error !== 'session_expired') XS.err = errMsg(e); }
  if (st.tab === 'more') { if (!silent || XS.seg === 'mine') paint(); if (XS.seg === 'mine' && (XS.mine || []).some((r) => r.status === 'waiting')) XS.t = setTimeout(() => { if (st.tab === 'more' && XS.seg === 'mine') xsLoad(true); }, 6000); }
}
function xsView() {
  const seg = segBar([['prod', 'عالمي'], ['num', 'أرقام'], ['rent', 'إيجار'], ['mine', 'أرقامي']], XS.seg, 'xsseg').replace('class="seg"', 'class="seg a2"');
  return `${tbar('خدمات إضافية', 'tab', 'home')}<div class="bd">${seg}${XS.err ? `<div class="note">${esc(XS.err)}</div>` : ''}${xsBody()}</div>`;
}
function xsBody() {
  const load = '<div class="skg"><i></i><i></i></div>';
  if (XS.seg === 'prod') return XS.prods == null ? load : XS.prods.length ? XS.prods.map((p) => `<div class="row"><div class="g"><b dir="auto">${esc(p.name)}</b></div><button class="btn s" data-a="xsprod" data-id="${esc(p.id)}">شراء</button></div>`).join('') : '<div class="empty big"><b>لا توجد منتجات عالمية حالياً</b></div>';
  if (XS.seg === 'num') {
    if (XS.cat == null) return load; const q = XS.q.trim().toLowerCase(); const list = (XS.cat.services || []).filter((s) => !q || s.name.toLowerCase().includes(q)).slice(0, 12);
    return `<label class="sr w">${ic('search')}<input id="xsq" placeholder="ابحث عن خدمة (Telegram, WhatsApp…)" value="${esc(XS.q)}" dir="ltr"></label>
    <div style="display:flex;gap:6px;flex-wrap:wrap;margin:10px 0">${list.map((s) => `<button class="btn s ${XS.svc === s.name ? '' : 'o'}" data-a="xssvc" data-n="${esc(s.name)}" dir="ltr">${esc(s.name)}</button>`).join('') || '<span class="mut">لا توجد نتائج</span>'}</div>
    <label class="fld"><span>الدولة</span><select id="xsc">${(XS.cat.countries || []).map((c) => `<option value="${esc(c.code)}" ${XS.country === c.code ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></label>
    <div class="mut" style="margin-bottom:10px">${XS.svc ? `<b dir="ltr">${esc(XS.svc)}</b>` : 'اختر الخدمة أولاً'}</div><button class="btn w" data-a="xsnum" ${XS.svc ? '' : 'disabled'}>عرض السعر</button>`;
  }
  if (XS.seg === 'rent') {
    if (XS.rent == null) return load; if (!XS.rent.length) return '<div class="empty big"><b>غير متاح حالياً</b></div>';
    const cur = XS.rent.find((r) => String(r.id) === XS.rid) || XS.rent[0];
    return `<label class="fld"><span>النوع</span><select id="xsr">${XS.rent.map((r) => `<option value="${r.id}" ${r.id === cur.id ? 'selected' : ''}>${esc(r.name)}${r.region ? ' · ' + esc(r.region) : ''}</option>`).join('')}</select></label>
    <label class="fld"><span>المدة (أيام)</span><select id="xsd">${cur.days.map((d) => `<option value="${d}" ${String(d) === XS.days ? 'selected' : ''}>${d}</option>`).join('')}</select></label><button class="btn w" data-a="xsrent">عرض السعر</button>`;
  }
  if (XS.mine == null) return load;
  const num = (XS.mine || []).map((r) => { const [t, c] = XS_ST[r.status] || [r.status, '']; return `<div class="box"><div style="display:flex;justify-content:space-between;align-items:center;gap:8px"><b dir="ltr">${esc(r.phone)}</b><span class="tag ${c}">${esc(t)}</span></div><div class="mut" dir="auto">${esc(r.service)} · ${esc(r.country)}</div>${r.code ? `<div style="margin-top:8px"><span class="mut">الكود</span><div><b dir="ltr" style="font-size:24px;letter-spacing:2px">${esc(r.code)}</b></div></div>` : ''}${r.status === 'waiting' ? `<button class="btn s o" style="margin-top:8px" data-a="xscancel" data-n="${esc(r.orders?.number)}">إلغاء</button>` : ''}</div>`; }).join('');
  const rn = (XS.rentals || []).map((r) => `<div class="box"><div style="display:flex;justify-content:space-between;align-items:center;gap:8px"><b dir="ltr">${esc(r.phone || '…')}</b><span class="tag ${r.status === 'active' ? 'ok' : 'pg'}">${r.status === 'active' ? 'نشط' : 'قيد التجهيز'}</span></div><div class="mut">${esc(r.days)} يوم${r.expires_at ? ' · ينتهي ' + fmtDate(r.expires_at) : ''}</div><button class="btn s" style="margin-top:8px" data-a="xsmsg" data-n="${esc(r.orders?.number)}">الرسائل</button></div>`).join('');
  return num || rn ? num + (rn ? `<div class="sh"><b>إيجار الأرقام</b></div>${rn}` : '') : '<div class="empty big"><b>لا توجد أرقام بعد</b></div>';
}
const xsVals = () => Object.fromEntries([...document.querySelectorAll('.xsf')].map((el) => [el.dataset.k, el.value.trim()]));
const xsReq = (d) => { const v = d.vals || {}; const i = {}; for (const k of d.ask) { if (k === 'fields') { const f = {}; for (const df of d.fdefs || []) if (v['f:' + df.key]) f[df.key] = v['f:' + df.key]; if (Object.keys(f).length) i.fields = f; } else if (v[k] !== '' && v[k] != null) i[k] = ['quantity', 'months'].includes(k) ? Number(v[k]) : v[k]; } return d.type === 'prod' ? { product_id: d.id, input: i } : d.body; };
function xsModal() {
  const d = XS.draft; const v = d.vals || {};
  modal(`<i class="grab"></i><div class="bh2"><div class="g"><h3 dir="auto">${esc(d.title)}</h3></div><button class="bk" data-a="close" aria-label="إغلاق">${ic('x')}</button></div>
  ${d.ask.map((k) => k === 'fields' ? (d.fdefs || []).map((df) => `<label class="fld"><span dir="auto">${esc(df.label || df.key)}</span><input class="xsf" data-k="f:${esc(df.key)}" value="${esc(v['f:' + df.key] || '')}" dir="auto" maxlength="100" autocomplete="off"></label>`).join('') : `<label class="fld"><span>${XS_ASK[k] || esc(k)}</span><input class="xsf" data-k="${esc(k)}" value="${esc(v[k] || '')}" ${['quantity', 'months', 'amount'].includes(k) ? 'inputmode="numeric"' : ''} dir="ltr" maxlength="200" autocomplete="off"></label>`).join('')}
  <div class="sum"><div><small>السعر</small><h4>${d.price != null ? xsMny(d.price) : '—'}</h4></div><div class="rem"><small>رصيد محفظتك</small><b>${st.wallet ? mW(st.wallet.balance) : '—'}</b></div></div>
  <div class="mut" style="margin-bottom:10px">يُخصم من رصيد محفظتك. السعر النهائي يؤكده الخادم.</div>
  <button class="cta" data-a="${d.price == null ? 'xsquote' : 'xsgo'}">${ic('bolt', 20, 2.2)} ${d.price == null ? 'عرض السعر' : 'تأكيد الشراء'}</button>`);
}
async function xsQuote() { const d = XS.draft; d.vals = { ...d.vals, ...xsVals() }; const r = await api(d.q, { method: 'POST', body: xsReq(d) }); if (r.available === false) { d.price = null; xsModal(); throw { error: 'product_unavailable' }; } d.price = r.price_usd; xsModal(); }
const xsOpen = (d, auto) => { XS.draft = { vals: {}, price: null, key: uuid(), ...d }; xsModal(); if (auto) guard(null, xsQuote); };
Object.assign(H, {
  xsseg: (b) => { XS.seg = b.dataset.k; XS.err = ''; paint(); xsLoad(); },
  xssvc: (b) => { XS.svc = b.dataset.n; paint(); },
  xsprod: (b) => { const p = (XS.prods || []).find((x) => x.id === b.dataset.id); if (p) xsOpen({ type: 'prod', id: p.id, title: p.name, ask: p.ask || [], fdefs: p.fields || [], q: '/routed/quote', o: '/routed/order' }, !(p.ask || []).length); },
  xsnum: () => { const c = $('#xsc')?.value || XS.country || (XS.cat?.countries || [])[0]?.code; XS.country = c; xsOpen({ type: 'sms', title: `${XS.svc} · ${(XS.cat.countries || []).find((x) => x.code === c)?.name || c}`, ask: [], body: { country: c, service: XS.svc }, q: '/sms/quote', o: '/sms/order' }, true); },
  xsrent: () => { const r = XS.rent.find((x) => String(x.id) === ($('#xsr')?.value || XS.rid)) || XS.rent[0]; const days = Number($('#xsd')?.value || XS.days || r.days[0]); xsOpen({ type: 'rent', title: `${r.name} · ${days}`, ask: [], body: { id: r.id, days }, q: '/rental/quote', o: '/rental/order' }, true); },
  xsquote: (b) => guard(b, xsQuote),
  xsgo: (b) => guard(b, async () => {
    const d = XS.draft; d.vals = { ...d.vals, ...xsVals() };
    try {
      const r = await api(d.o, { method: 'POST', body: { ...xsReq(d), expected_price_usd: d.price, idempotency_key: d.key } });
      closeM(); XS.draft = null; toast(r.status === 'already_processing' ? tt('الطلب قيد المعالجة') : tt('تم إرسال الطلب')); XS.seg = 'mine'; XS.mine = null; loadWallet(); paint(); xsLoad();
    } catch (e) {
      if (!['network', 'timeout'].includes(e.error)) d.key = uuid(); // a definite failure was refunded: a retry must be a NEW purchase; an unknown one keeps the key so it can never double-buy
      if (e.error === 'price_changed') { try { await xsQuote(); } catch { /* shown below */ } }
      throw e;
    }
  }),
  xscancel: (b) => { if (confirm(tt('إلغاء الطلب؟'))) guard(b, async () => { await api('/sms/cancel', { method: 'POST', body: { number: b.dataset.n } }); toast(tt('تم')); loadWallet(); xsLoad(); }); },
  xsmsg: (b) => guard(b, async () => { const r = await api('/rental/messages?number=' + encodeURIComponent(b.dataset.n)); modal(`<i class="grab"></i><div class="bh2"><div class="g"><h3 dir="ltr">${esc(r.phone || '')}</h3></div><button class="bk" data-a="close" aria-label="إغلاق">${ic('x')}</button></div>${(r.messages || []).length ? r.messages.map((m) => `<div class="box"><div dir="auto">${esc(m.body)}</div><div class="mut">${m.received_at ? fmtDate(m.received_at) : ''}</div></div>`).join('') : '<div class="empty">لا توجد رسائل بعد</div>'}`); }),
});
document.addEventListener('input', (e) => { if (e.target.id === 'xsq') { XS.q = e.target.value; paint(); } });
document.addEventListener('change', (e) => { const i = e.target.id; if (i === 'xsc') XS.country = e.target.value; else if (i === 'xsr') { XS.rid = e.target.value; XS.days = ''; paint(); } else if (i === 'xsd') XS.days = e.target.value; });
document.addEventListener('error', (e) => { const i = e.target; if (i.tagName === 'IMG' && i.classList.contains('th')) { const d = document.createElement('div'); d.className = 'th fallback'; d.style.cssText = i.style.cssText; d.textContent = (i.dataset.n || '?').trim().charAt(0).toUpperCase(); i.replaceWith(d); } }, true);
document.addEventListener('lamha:lang', () => { closeM(); paint(); });
document.addEventListener('lamha:expired', () => { st.me = null; st.wallet = null; st.orders = null; closeM(); paint(); toast(tt('انتهت الجلسة، سجّل الدخول من جديد'), true); });
document.addEventListener('click', (e) => { const b = e.target.closest('[data-a]'); if (b && H[b.dataset.a]) H[b.dataset.a](b, e); });
let qt; document.addEventListener('input', (e) => { if (e.target.id === 'ta') { const h = $('#tah'), v = Number(e.target.value); if (h) h.textContent = v > 0 && wr() ? '≈ $' + (Math.round((v / wr()) * 100) / 100).toFixed(2) + ' USD' : ''; } if (e.target.id === 'sq') { st.shop.q = e.target.value; st.shop.show = 24; paint(); } });
loadRates().then(() => { if (S) paint(); });
(async () => { if (S) { await loadMe(); if (!st.me) setSession(null); } paint(); if (S) go(location.search.includes('topup=return') ? 'wallet' : 'home'); })();
