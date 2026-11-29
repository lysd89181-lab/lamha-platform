const A = { me: null, tab: 'stats', data: null, err: '', drawer: false };
const PC = { service: 'all', q: '', f: '', show: 40, catId: '', offSrv: '', cats: [], stats: [], offers: [], rules: [], loading: false, err: '', shop: { service: 'top_ups', items: [], f: '', show: 60, loading: false, msg: '' } };
const TABS = [
  ['stats', 'الإحصائيات', 'orders'],
  ['orders', 'الطلبات', 'orders'],
  ['provider_orders', 'طلبات المزود', 'orders'],
  ['pv_catalog', 'الكتالوج وإضافة المنتجات', 'pricing'],
  ['provider_catalog', 'الكتالوج القديم', 'pricing'],
  ['pv_providers', 'المزودون', 'settings'],
  ['pv_routing', 'التوجيه (متقدم)', 'pricing'],
  ['pv_hooks', 'سجل Webhooks', 'settings'],
  ['customers', 'العملاء', 'support'],
  ['verifications', 'التوثيق', 'verification'],
  ['payments', 'المدفوعات', 'finance'],
  ['transactions', 'المعاملات المالية', 'finance'],
  ['tickets', 'الشكاوى', 'support'],
  ['settings', 'إعدادات العربون والرسوم', 'settings'],
  ['pricing', 'التسعير', 'pricing'],
  ['services', 'الخدمات', 'services'],
  ['staff', 'المشرفون', 'staff'],
  ['audit', 'سجل العمليات', 'settings'],
];
const SET_LABEL = { shein_deposit_pct: 'نسبة عربون SHEIN %', shein_shipping_usd: 'شحن SHEIN (USD)', shein_extra_fee_usd: 'رسوم SHEIN الإضافية (USD)', topup_min_usd: 'أدنى شحن (USD)', topup_max_usd: 'أقصى شحن (USD)', rate_default: 'سعر الصرف العام (د.ل لكل 1$) — 0 = عرض بالدولار', rate_wallet: 'صرف المحفظة (د.ل لكل 1$)', rate_gift_cards: 'صرف بطاقات الهدايا (د.ل لكل 1$)', rate_top_ups: 'صرف شحن الألعاب (د.ل لكل 1$)', rate_shein: 'صرف SHEIN (د.ل لكل 1$)' };
const PERMS = ['orders', 'products', 'verification', 'support', 'finance', 'settings', 'pricing', 'services'];
const can = (p) => Boolean(A.me?.staff && (A.me.staff.role === 'super_admin' || (A.me.staff.permissions || []).includes(p)));
const isOwner = () => A.me?.staff?.role === 'super_admin';
const fmtMoney = (v) => (typeof usd === 'function' ? usd(v) : '$' + Number(v || 0).toFixed(2));
const fmtErr = (e) => (typeof errMsg === 'function' ? errMsg(e) : (e?.error || e?.message || String(e || 'خطأ')));

function loginView() {
  return `<div class="hd">${langBtn()}<img src="logo.png" alt="LAMHA" data-notr="1"><span></span></div><div class="pg" style="max-width:420px;margin:auto"><div class="top" style="padding:0 0 12px">دخول الإدارة</div><label class="fld"><span>البريد</span><input id="em" type="email" dir="ltr"></label><label class="fld"><span>كلمة المرور</span><input id="pw" type="password" dir="ltr"></label><button class="btn w" data-a="login">دخول</button></div>`;
}

function table(rows, actions) {
  if (!rows?.length) return '<div class="empty">لا توجد بيانات</div>';
  const cols = Object.keys(rows[0]);
  return `<div class="tw"><table><thead><tr>${cols.map((c) => `<th>${esc(c)}</th>`).join('')}${actions ? '<th></th>' : ''}</tr></thead><tbody>${rows.map((r) => `<tr>${cols.map((c) => `<td data-l="${esc(c)}">${/_at$/.test(c) && r[c] ? fmtDate(r[c]) : esc(typeof r[c] === 'object' ? JSON.stringify(r[c]) : r[c])}</td>`).join('')}${actions ? `<td data-l="">${actions(r)}</td>` : ''}</tr>`).join('')}</tbody></table></div>`;
}

const ob = (a, id, t, c = '') => `<button class="btn s ${c}" data-a="${a}" data-id="${esc(id)}">${t}</button> `;

const SVC_LIST = [['top_ups', 'شحن الألعاب المباشر'], ['gift_cards', 'بطاقات الهدايا']];
const ruleOf = (scope, key) => (PC.rules || []).find((r) => r.scope === scope && (r.scope_key || '') === key);
function rulesPanel() {
  const row = (scope, key, label, i) => { const r = ruleOf(scope, key); return `<tr><td data-l="النطاق">${label}</td><td data-l="ربح %"><input id="rp_${i}" value="${esc(r ? r.percent : 0)}" style="width:70px" dir="ltr" inputmode="decimal"></td><td data-l="ربح ثابت"><input id="rf_${i}" value="${esc(r ? r.fixed_usd : 0)}" style="width:70px" dir="ltr" inputmode="decimal"></td><td data-l=""><button class="btn s" data-a="pc_rule" data-scope="${scope}" data-key="${key}" data-i="${i}">حفظ</button></td></tr>`; };
  return `<div class="box"><div class="sec" style="margin-top:0">نسب الربح لكل الخدمات</div><div class="mut" style="margin-bottom:8px">القاعدة العامة تشمل كل المزودين والخدمات. قاعدة الخدمة تتغلب عليها، وقاعدة المنتج تتغلب على الاثنتين (لا تُجمع النسب).</div>
    <div class="tw"><table><thead><tr><th>النطاق</th><th>ربح %</th><th>ربح ثابت</th><th></th></tr></thead><tbody>${row('global', '', 'عام (كل الخدمات)', 0)}${SVC_LIST.map(([k, l], n) => row('service', k, l, n + 1)).join('')}</tbody></table></div></div>`;
}
function shopPanel() {
  const S2 = PC.shop; const q = S2.f.trim().toLowerCase(); const all = q ? S2.items.filter((c) => (c.id + ' ' + c.name).toLowerCase().includes(q)) : S2.items; const list = all.slice(0, S2.show); const vis = S2.items.filter((c) => c.visible).length;
  const byId = new Map(S2.items.map((c) => [c.id, c.name]));
  return `<div class="box"><div class="sec" style="margin-top:0">المتجر: ما يظهر للزبائن</div>
    <div class="mut" style="margin-bottom:8px">«مزامنة» تجلب كل تصنيفات المزود بدون حد. التصنيفات الجديدة تبدأ مخفية، وإنت تختار شن يظهر في المتجر.</div>
    <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:end"><label class="fld" style="flex:1;min-width:160px;margin:0"><span>الخدمة</span><select id="cs_srv">${SVC_LIST.map(([k, l]) => `<option value="${k}" ${S2.service === k ? 'selected' : ''}>${l}</option>`).join('')}</select></label><button class="btn" data-a="cs_sync">مزامنة من المزود</button><button class="btn o" data-a="cs_load">تحميل القائمة</button></div>
    ${S2.msg ? `<div class="note" style="margin-top:10px">${esc(S2.msg)}</div>` : ''}
    ${S2.loading ? '<div class="empty">جارٍ التحميل…</div>' : !S2.items.length ? '<div class="empty">اضغط مزامنة لجلب كل التصنيفات</div>' : `
      <div class="mut" style="margin:10px 0 6px">الظاهر للزبائن: ${vis} من ${S2.items.length}</div>
      <div class="pcbar"><input id="cs_f" value="${esc(S2.f)}" placeholder="بحث في كل التصنيفات…" dir="ltr"><span class="mut">${all.length}</span></div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin:8px 0"><button class="btn s" data-a="cs_bulk" data-v="1">إظهار كل النتائج (${all.length})</button><button class="btn s o" data-a="cs_bulk" data-v="0">إخفاء كل النتائج</button></div>
      <div class="tw"><table><thead><tr><th>الاسم</th><th>ID</th><th>القسم الرئيسي</th><th>في المتجر</th></tr></thead><tbody>
      ${list.map((c) => `<tr><td data-l="الاسم" dir="auto">${esc(c.name)}</td><td data-l="ID" dir="ltr">${esc(c.id)}</td><td data-l="القسم الرئيسي" dir="auto">${c.parent ? esc(byId.get(c.parent) || c.parent) : '—'}</td><td data-l="في المتجر"><button class="btn s ${c.visible ? '' : 'o'}" data-a="cs_vis" data-id="${esc(c.id)}" data-v="${c.visible ? 0 : 1}">${c.visible ? 'ظاهر' : 'مخفي'}</button></td></tr>`).join('')}
      </tbody></table></div>${all.length > list.length ? `<button class="btn o w" style="margin-top:8px" data-a="cs_more">عرض المزيد (${all.length - list.length})</button>` : ''}`}
  </div>`;
}
function catalogTab() {
  const opts = [['all', 'كل الخدمات (كل المزودين)'], ...SVC_LIST].map(([k, l]) => `<option value="${k}" ${PC.service === k ? 'selected' : ''}>${l}</option>`).join('');
  const tag = (s) => (s === 'product' ? 'قاعدة منتج' : s === 'service' ? 'قاعدة خدمة' : s === 'global' ? 'قاعدة عامة' : 'بدون ربح');
  return shopPanel() + rulesPanel() + `
    <div class="box">
      <div class="sec" style="margin-top:0">جلب الخدمات والعروض من المزود</div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:end">
        <label class="fld" style="flex:1;min-width:160px;margin:0"><span>الخدمة</span><select id="pc_srv">${opts}</select></label>
        <label class="fld" style="flex:1;min-width:160px;margin:0"><span>بحث</span><input id="pc_q" value="${esc(PC.q)}" placeholder="PUBG, Steam..." dir="ltr"></label>
        <button class="btn w" data-a="pc_cats">جلب التصنيفات</button>
      </div>
      ${PC.err ? `<div class="note" style="margin-top:10px">${esc(PC.err)}</div>` : ''}
    </div>
    <div class="box">
      <div class="sec" style="margin-top:0">التصنيفات (${PC.cats.length})</div>
      ${PC.stats.map((x) => `<div class="mut">${esc(x.service)}: ${x.shown} / ${x.total}${x.complete ? '' : ' — ' + tt('لم يُجلب الكل: استعمل البحث للباقي')}</div>`).join('')}
      ${PC.loading && !PC.cats.length ? '<div class="empty">جارٍ التحميل…</div>' : !PC.cats.length ? '<div class="empty">اضغط جلب التصنيفات</div>' : (() => {
        const q = PC.f.trim().toLowerCase(); const all = q ? PC.cats.filter((c) => (c.id + ' ' + c.name).toLowerCase().includes(q)) : PC.cats; const list = all.slice(0, PC.show);
        return `<div class="pcbar"><input id="pc_f" value="${esc(PC.f)}" placeholder="تصفية النتائج المحملة…" dir="ltr"><span class="mut">${all.length}</span></div>
        <div class="tw"><table><thead><tr><th>الخدمة</th><th>ID</th><th>الاسم</th><th></th></tr></thead><tbody>
          ${list.map((c) => `<tr><td data-l="الخدمة" dir="ltr">${esc(c.service)}</td><td data-l="ID" dir="ltr">${esc(c.id)}</td><td data-l="الاسم" dir="auto">${esc(c.name)}</td><td data-l=""><button class="btn s ${PC.catId === c.id && PC.offSrv === c.service ? '' : 'o'}" data-a="pc_offers" data-id="${esc(c.id)}" data-srv="${esc(c.service)}">جلب العروض</button></td></tr>`).join('')}
        </tbody></table></div>
        ${all.length > list.length ? `<button class="btn o w" style="margin-top:8px" data-a="pc_more">عرض المزيد (${all.length - list.length})</button>` : ''}`; })()}
    </div>
    <div class="box">
      <div class="sec" style="margin-top:0">العروض (${PC.offers.length})${PC.catId ? ` · <span dir="ltr">${esc(PC.catId)}</span>` : ''}</div>
      <div class="mut" style="margin-bottom:8px">الأولوية: منتج ← خدمة ← عام (لا تُجمع النسب). سعر البيع = التكلفة × (1 + النسبة) + الربح الثابت.</div>
      ${PC.loading && PC.cats.length && !PC.offers.length ? '<div class="empty">جارٍ التحميل…</div>' : !PC.offers.length ? '<div class="empty">اختر تصنيفاً لعرض الأسعار وتعديل الربح</div>' : `
        <div class="tw"><table><thead><tr><th>ID</th><th>العرض</th><th>التكلفة</th><th>سعر البيع</th><th>الربح</th><th>القاعدة</th><th>ربح %</th><th>ربح ثابت</th><th></th></tr></thead><tbody>
          ${PC.offers.map((o, i) => `<tr>
            <td data-l="ID" dir="ltr">${esc(o.id)}</td><td data-l="العرض" dir="auto">${esc(o.name)}</td>
            <td data-l="التكلفة" dir="ltr">$${esc(o.cost_usd)}</td><td data-l="سعر البيع" dir="ltr"><b>${esc(fmtMoney(o.price_usd))}</b></td><td data-l="الربح" dir="ltr">$${esc(Number(o.profit_usd).toFixed(4))}</td>
            <td data-l="القاعدة"><span class="tag ${o.rule.scope === 'product' ? 'ok' : ''}">${tag(o.rule.scope)}</span></td>
            <td data-l="ربح %"><input id="pct_${i}" value="${esc(o.rule.percent)}" style="width:70px" dir="ltr" inputmode="decimal"></td>
            <td data-l="ربح ثابت"><input id="fix_${i}" value="${esc(o.rule.fixed_usd)}" style="width:70px" dir="ltr" inputmode="decimal"></td>
            <td data-l="" style="white-space:nowrap"><button class="btn s" data-a="pc_price" data-pid="${esc(o.pid)}" data-idx="${i}">حفظ</button>${o.rule.scope === 'product' ? ` <button class="btn s o" data-a="pc_rm" data-pid="${esc(o.pid)}">إزالة قاعدة المنتج</button>` : ''}</td>
          </tr>`).join('')}
        </tbody></table></div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:end;margin-top:10px"><label class="fld" style="margin:0"><span>ربح % لكل العروض</span><input id="bulk_pct" value="0" style="width:90px" dir="ltr" inputmode="decimal"></label><label class="fld" style="margin:0"><span>ربح ثابت</span><input id="bulk_fix" value="0" style="width:90px" dir="ltr" inputmode="decimal"></label><button class="btn" data-a="pc_bulk">تطبيق على كل عروض التصنيف</button></div>`}
    </div>
  `;
}

function body() {
  if (A.tab === 'provider_catalog') return catalogTab();
  if (A.tab.startsWith('pv_')) return pvBody();
  if (A.err) return `<div class="note">${esc(A.err)}</div><button class="btn o" data-a="retry">إعادة المحاولة</button>`;
  if (A.data == null) return '<div class="empty">جارٍ التحميل…</div>';
  const d = A.data;
  const t = A.tab;
  if (t === 'stats') return `<div class="tabs" style="flex-wrap:wrap">${[['العملاء', d.customers], ['الطلبات', d.orders], ['مدفوعات معلقة', d.pending_payments], ['تحتاج إجراء', d.needs_action], ['الإيراد (USD)', fmtMoney(d.revenue_usd)], ['الربح المتوقع (USD)', fmtMoney(d.expected_profit_usd)]].map(([k, v]) => `<div class="box" style="min-width:150px;margin:0"><div class="mut">${k}</div><b style="font-size:20px">${esc(v)}</b></div>`).join('')}</div>`;
  if (t === 'orders') return table(d, (r) => (r.service === 'shein' ? (r.status === 'paid' ? ob('o_processing', r.id, 'بدء الشراء') : '') + (r.status === 'processing' ? ob('o_complete', r.id, 'تم التسليم') : '') : r.status === 'processing' ? (r.provider_order_ref ? ob('o_sync', r.id, 'مزامنة', 'o') : ob('o_cands', r.id, 'مطابقة طلب المزود', 'o')) : '') + (['paid', 'processing', 'failed'].includes(r.status) ? ob('o_fail', r.id, 'فشل + استرداد', 'd') : ''));
  if (t === 'provider_orders') return `<div class="note"><div><code>failed_check_refund</code> = <span>رجّعنا المبلغ للعميل لكن المزود قد لا يُرجعه تلقائياً: افتح تذكرة عند ReSellCodes.</span></div><div><code>needs_review</code> = <span>لم نعرف نتيجة الإرسال: طابقه من تبويب الطلبات.</span></div></div>` + table(d);
  if (t === 'verifications') return table(d, (r) => (r.status === 'pending' ? ob('v_view', r.id, 'عرض الوثيقة', 'o') + ob('v_ok', r.id, 'قبول') + ob('v_no', r.id, 'رفض', 'd') : ''));
  if (t === 'tickets') return table(d, (r) => (r.status === 'open' ? ob('t_close', r.id, 'إغلاق') : ''));
  if (t === 'settings') return `<div class="box">${d.map((s) => `<label class="fld"><span>${esc(SET_LABEL[s.key] || s.key)}</span><div style="display:flex;gap:8px"><input id="s_${esc(s.key)}" value="${esc(s.value)}" dir="ltr" inputmode="decimal"><button class="btn s" data-a="set_save" data-id="${esc(s.key)}">حفظ</button></div></label>`).join('')}</div>`;
  if (t === 'pricing') return `<div class="mut" style="margin-bottom:8px">الأولوية: منتج ← خدمة ← عام (لا تُجمع النسب). مفتاح المنتج مثل <span dir="ltr">gift_cards:ID</span> أو <span dir="ltr">shein:ID</span></div>${table(d)}<div class="box" style="margin-top:12px"><div class="sec" style="margin-top:0">إضافة/تعديل قاعدة</div><label class="fld"><span>النطاق</span><select id="p_scope"><option value="global">عام</option><option value="service">خدمة</option><option value="product">منتج</option></select></label><label class="fld"><span>المفتاح (للخدمة/المنتج)</span><input id="p_key" dir="ltr"></label><label class="fld"><span>نسبة الربح %</span><input id="p_pct" value="0" dir="ltr"></label><label class="fld"><span>ربح ثابت USD</span><input id="p_fix" value="0" dir="ltr"></label><button class="btn w" data-a="p_save">حفظ</button></div>`;
  if (t === 'services') return table(d, (r) => ob('sv_en', r.key, r.enabled ? 'إيقاف' : 'تفعيل', r.enabled ? 'd' : '') + ob('sv_ver', r.key, r.requires_verification ? 'إلغاء شرط التوثيق' : 'اشتراط التوثيق', 'o'));
  if (t === 'staff') return table(d, (r) => (isOwner() && r.role !== 'super_admin' ? ob('st_rm', r.user_id, 'حذف', 'd') : '')) + (isOwner() ? `<div class="box" style="margin-top:12px"><div class="sec" style="margin-top:0">إضافة مشرف</div><label class="fld"><span>معرّف المستخدم (UUID)</span><input id="st_id" dir="ltr"></label><div class="tabs" style="flex-wrap:wrap">${PERMS.map((p) => `<label class="tag"><input type="checkbox" class="stp" value="${p}"> ${p}</label>`).join('')}</div><button class="btn w" data-a="st_add">حفظ الصلاحيات</button></div>` : '');
  return table(d);
}

const NAV_GROUPS = [
  ['الرئيسية', ['stats']], ['إدارة الطلبات', ['orders', 'provider_orders']],
  ['الكتالوج والخدمات', ['pv_catalog', 'pv_routing', 'services', 'pricing']],
  ['المزودون والتكاملات', ['pv_providers', 'pv_hooks']],
  ['العملاء والدعم', ['customers', 'verifications', 'tickets']],
  ['المالية', ['payments', 'transactions']], ['الإدارة والإعدادات', ['settings', 'staff', 'audit']]
];
function adminNav() {
  return NAV_GROUPS.map(([group, keys]) => {
    const items = TABS.filter(([k, , perm]) => keys.includes(k) && can(perm));
    return items.length ? `<section class="adm-nav-group"><div class="adm-nav-title">${group}</div>${items.map(([k, n]) => `<button class="adm-nav-item ${A.tab === k ? 'active' : ''}" data-a="tab" data-k="${k}"><span class="adm-nav-dot"></span><span>${n}</span></button>`).join('')}</section>` : '';
  }).join('');
}
function paint() {
  const el = $('#app');
  if (!el) return;
  if (!S) { el.innerHTML = loginView(); return; }
  if (!A.me) { el.innerHTML = '<div class="empty">جارٍ التحميل…</div>'; return; }
  if (!A.me.staff) {
    el.innerHTML = `<div class="pg"><div class="note">هذا الحساب ليس من فريق الإدارة.</div><button class="btn o" data-a="out">خروج</button></div>`;
    return;
  }
  const current = TABS.find(x => x[0] === A.tab)?.[1] || 'لوحة الإدارة';
  el.innerHTML = `<header class="adm-top"><div class="adm-brand"><button class="adm-menu" data-a="drawer" aria-label="فتح القائمة">☰</button><img src="logo.png" alt="LAMHA" data-notr="1"><span>لوحة الإدارة</span></div><div class="adm-top-actions">${langBtn()}<button class="adm-logout" data-a="out">خروج</button></div></header>
    <div class="adm-layout"><aside class="adm-sidebar"><div class="adm-side-head"><b>LAMHA</b><small>إدارة المنصة</small></div><nav>${adminNav()}</nav></aside>
    <div class="adm-backdrop ${A.drawer ? 'show' : ''}" data-a="drawer"></div><aside class="adm-drawer ${A.drawer ? 'open' : ''}"><div class="adm-side-head"><b>LAMHA</b><button data-a="drawer" aria-label="إغلاق">✕</button></div><nav>${adminNav()}</nav></aside>
    <main class="adm-main"><div class="adm-page-head"><div><div class="adm-eyebrow">LAMHA / ADMIN</div><h1>${current}</h1></div><span class="adm-live"><i></i> لوحة الإدارة</span></div><div class="adm-content">${body()}</div></main></div>`;
}

async function load() {
  if (A.tab === 'provider_catalog') { paint(); pcLoadRules(); return; }
  if (A.tab.startsWith('pv_')) { paint(); pvLoad(); return; }
  A.data = null; A.err = ''; paint();
  const t = A.tab;
  try {
    A.data = await api(t === 'stats' ? '/admin/stats' : t === 'settings' ? '/admin/settings' : `/admin/list/${t === 'customers' ? 'customers' : t}`);
  } catch (e) {
    A.err = fmtErr(e);
  }
  paint();
}

const act = (b, fn) => guard(b, async () => { await fn(); toast('تم'); load(); });
const post = (p, body) => api(p, { method: 'POST', body });

async function csLoad(srv) { const S2 = PC.shop; S2.service = srv; S2.loading = true; S2.show = 60; paint(); try { S2.items = (await api('/admin/catalog?' + new URLSearchParams({ service: srv }))).items || []; } catch (e) { S2.msg = fmtErr(e); S2.items = []; } S2.loading = false; paint(); }
async function pcLoadRules() { try { PC.rules = (await api('/admin/list/pricing')) || []; } catch (e) { PC.err = fmtErr(e); } paint(); }
async function pcLoadOffers() {
  PC.err = ''; PC.loading = true; paint();
  try { PC.offers = (await api(`/admin/provider/offers?${new URLSearchParams({ service: PC.offSrv || PC.service, id: PC.catId })}`))?.offers || []; if (!PC.offers.length) PC.err = tt('لا توجد عروض نشطة لهذا التصنيف الآن'); }
  catch (e) { PC.offers = []; PC.err = fmtErr(e); }
  PC.loading = false; paint();
}
/* ===== providers / routing / webhooks (admin) ===== */
const PV = { prov: null, bal: {}, raw: { out: '' }, rt: null, hooks: null, edit: null, err: '' };
const PV_LBL = { bulkepin: 'Bulk Epin', smspool: 'SMSPool', resellcodes: 'ReSellCodes' };
const PV_KINDS = ['topups', 'giftcards', 'gamekeys', 'steam-gift', 'steam-topup', 'telegram-stars', 'telegram-premium', 'manual'];
const PV_OFFERS = [['', '— بدون —'], ...PV_KINDS.map((k) => ['bulkepin|' + k, 'Bulk Epin · ' + k]), ['resellcodes|gift_cards', 'ReSellCodes · gift_cards'], ['resellcodes|game_keys', 'ReSellCodes · game_keys'], ['resellcodes|top_ups', 'ReSellCodes · top_ups']];
const PV_SVC = ['gift_cards', 'game_keys', 'top_ups', 'steam', 'telegram', 'manual'];
const pvHealth = (h) => `<span class="tag ${h === 'up' ? 'ok' : h === 'degraded' ? 'pg' : h ? 'bad' : ''}">${h === 'up' ? 'يعمل' : h === 'degraded' ? 'متدهور' : h === 'down' ? 'متوقف' : 'لم يُفحص'}</span>`;
async function pvLoad() {
  PV.err = '';
  try { if (A.tab === 'pv_catalog') await pvcLoadAll(); else if (A.tab === 'pv_providers') PV.prov = await api('/admin/providers'); else if (A.tab === 'pv_routing') PV.rt = await api('/admin/routing'); else PV.hooks = await api('/admin/webhooks/logs'); } catch (e) { PV.err = fmtErr(e); }
  paint();
}
function pvProviders() {
  if (!PV.prov) return '<div class="empty">جارٍ التحميل…</div>';
  const bal = Object.entries(PV.bal).filter(([, v]) => v != null).map(([k, v]) => `<div class="mut" dir="ltr">${esc(PV_LBL[k] || k)}: ${esc(typeof v === 'object' ? JSON.stringify(v) : v)}</div>`).join('');
  const P2 = ['/ping', '/balance', '/catalog', '/products', '/offers', '/transactions'];
  return `<div class="tw"><table><thead><tr><th>المزود</th><th>المفتاح</th><th>الحالة</th><th>آخر فحص</th><th>آخر خطأ</th><th>الطلبات</th><th>ناجحة</th><th>فاشلة</th><th>للمراجعة</th><th></th></tr></thead><tbody>${PV.prov.map((r) => `<tr><td data-l="المزود">${esc(PV_LBL[r.provider] || r.provider)}</td><td data-l="المفتاح">${r.configured ? 'مضبوط' : 'غير مضبوط'}</td><td data-l="الحالة">${pvHealth(r.health)}${r.disabled ? ' <span class="tag bad">معطّل</span>' : ''}</td><td data-l="آخر فحص">${r.checked_at ? fmtDate(r.checked_at) : '—'}</td><td data-l="آخر خطأ" dir="ltr">${esc(r.last_error || '—')}</td><td data-l="الطلبات">${esc(r.orders)}</td><td data-l="ناجحة">${esc(r.completed)}</td><td data-l="فاشلة">${esc(r.failed)}</td><td data-l="للمراجعة">${esc(r.needs_review)}</td><td data-l="">${ob('pv_check', r.provider, 'فحص الاتصال')}</td></tr>`).join('')}</tbody></table></div>${bal ? `<div class="box" style="margin-top:12px"><div class="sec" style="margin-top:0">الرصيد لدى المزود</div>${bal}</div>` : ''}
  <div class="box" style="margin-top:12px"><div class="sec" style="margin-top:0">Bulk Epin: رد خام (لإعداد الربط)</div><div class="mut" style="margin-bottom:8px">اجلب الرد الحقيقي وانسخه وأرسله لإكمال BULKEPIN_FIELD_MAP. لا يظهر أي مفتاح.</div>
  <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:end"><label class="fld" style="flex:1;min-width:130px;margin:0"><span>المسار</span><select id="pv_rp">${P2.map((p) => `<option>${p}</option>`).join('')}</select></label><label class="fld" style="flex:1;min-width:130px;margin:0"><span>kind</span><input id="pv_rk" value="giftcards" dir="ltr"></label><label class="fld" style="flex:1;min-width:130px;margin:0"><span>id (اختياري)</span><input id="pv_ri" dir="ltr"></label><button class="btn" data-a="pv_raw">جلب</button></div>
  ${PV.raw.out ? `<pre dir="ltr" style="white-space:pre-wrap;word-break:break-all;max-height:320px;overflow:auto;background:var(--chip);padding:10px;border-radius:10px;margin:10px 0 6px;font-size:11.5px" data-notr="1">${esc(PV.raw.out.slice(0, 12000))}</pre><button class="btn s o" data-a="pv_copy">نسخ</button>` : ''}</div>`;
}
function pvRouting() {
  if (!PV.rt) return '<div class="empty">جارٍ التحميل…</div>';
  const products = PV.rt.products || {}; const cfg = PV.rt.cfg || {}; const dis = cfg.disabledProviders || []; const ids = Object.keys(products); const ed = PV.edit;
  const offerSel = (i) => { const o = ed?.offers?.[i]; const v = o ? (o.provider === 'bulkepin' ? 'bulkepin|' + o.kind : 'resellcodes|' + o.service) : ''; return `<div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:8px"><select id="pv_o${i}" style="flex:1;min-width:170px">${PV_OFFERS.map(([k, l]) => `<option value="${k}" ${k === v ? 'selected' : ''}>${l}</option>`).join('')}</select><textarea id="pv_oi${i}" rows="2" dir="ltr" style="flex:2;min-width:200px" placeholder='{"quantity":100}'>${o && Object.keys(o.input || {}).length ? esc(JSON.stringify(o.input)) : ''}</textarea></div>`; };
  const form = ed ? `<div class="box"><div class="sec" style="margin-top:0">${ed.id ? 'تعديل منتج' : 'إضافة منتج'}</div>
    <label class="fld"><span>المعرّف (a-z 0-9 _ -)</span><input id="pv_id" value="${esc(ed.id || '')}" dir="ltr" ${ed.id ? 'readonly' : ''}></label><label class="fld"><span>الاسم الظاهر للزبون</span><input id="pv_name" value="${esc(ed.name || '')}"></label>
    <label class="fld"><span>الخدمة</span><select id="pv_srv">${PV_SVC.map((k) => `<option ${ed.service === k ? 'selected' : ''}>${k}</option>`).join('')}</select></label>
    <label class="fld"><span>وضع التوجيه</span><select id="pv_mode">${[['auto', 'تلقائي (الأرخص)'], ['pinned', 'مثبّت على مزود'], ['manual', 'يدوي (مزود محدد)'], ['disabled', 'معطّل']].map(([k, l]) => `<option value="${k}" ${(ed.mode || 'auto') === k ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
    <label class="fld"><span>المزود (للمثبّت/اليدوي فقط)</span><select id="pv_prov"><option value="">—</option>${['bulkepin', 'resellcodes'].map((k) => `<option ${ed.provider === k ? 'selected' : ''}>${k}</option>`).join('')}</select></label>
    <div class="mut" style="margin-bottom:6px">العروض: النوع + مدخلات ثابتة JSON (مثل category_id, offer_id). ما يكتبه الزبون لا يغيّر هذه القيم.</div>${[0, 1, 2].map(offerSel).join('')}
    <div style="display:flex;gap:8px"><button class="btn" data-a="pv_save">حفظ</button><button class="btn o" data-a="pv_cancel">إلغاء</button></div></div>` : `<button class="btn w" data-a="pv_edit" data-id="">إضافة منتج</button>`;
  return `<div class="box"><div class="sec" style="margin-top:0">إعدادات التوجيه</div><div style="display:flex;gap:14px;flex-wrap:wrap;margin-bottom:8px">${['bulkepin', 'resellcodes'].map((k) => `<label style="display:flex;gap:6px;align-items:center"><input type="checkbox" class="pvdis" value="${k}" ${dis.includes(k) ? 'checked' : ''}> إيقاف ${PV_LBL[k]}</label>`).join('')}</div>
    <label class="fld"><span>أدنى ربح متوقع (USD) — فارغ = بدون حد</span><input id="pv_minp" value="${esc(cfg.minProfitUsd || '')}" dir="ltr" inputmode="decimal"></label><button class="btn s" data-a="pv_cfg">حفظ الإعدادات</button></div>
    <div class="sec">المنتجات الموحدة (${ids.length})</div>${ids.length ? table(ids.map((id) => ({ id, name: products[id].name, service: products[id].service, mode: products[id].mode || 'auto', provider: products[id].provider || '—', offers: products[id].offers.map((o) => o.provider + ':' + (o.kind || o.service)).join(' , ') })), (r) => ob('pv_edit', r.id, 'تعديل', 'o') + ob('pv_del', r.id, 'حذف', 'd')) : '<div class="empty">لا توجد منتجات موحدة بعد</div>'}<div style="margin-top:12px">${form}</div>`;
}
function pvHooks() {
  if (!PV.hooks) return '<div class="empty">جارٍ التحميل…</div>';
  return `<div class="mut" style="margin-bottom:8px">أحداث SMSPool المستلمة. «لم تُعالج» تعني فشلت المعالجة: أعدها بعد حل السبب.</div>${table(PV.hooks.map((h) => ({ id: h.id, event: h.payload?.event || '—', event_id: h.event_id, processed_at: h.processed_at })), (r) => (r.processed_at ? '' : ob('pv_replay', r.id, 'إعادة معالجة')))}`;
}
function pvBody() {
  if (PV.err) return `<div class="note">${esc(PV.err)}</div><button class="btn o" data-a="retry">إعادة المحاولة</button>`;
  return A.tab === 'pv_catalog' ? pvcView() : A.tab === 'pv_providers' ? pvProviders() : A.tab === 'pv_routing' ? pvRouting() : pvHooks();
}
const PVH = {
  pv_check: (b) => guard(b, async () => { const r = await post('/admin/providers/check', { provider: b.dataset.id }); PV.bal[b.dataset.id] = r.balance; toast(r.health === 'up' ? tt('الاتصال سليم') : tt('فشل الفحص: ') + (r.error || r.health), r.health !== 'up'); await pvLoad(); }),
  pv_raw: (b) => guard(b, async () => {
    const q = new URLSearchParams({ path: $('#pv_rp').value }); const k = $('#pv_rk').value.trim(); const i = $('#pv_ri').value.trim(); if (k) q.set('kind', k); if (i) q.set('id', i);
    try { PV.raw.out = JSON.stringify((await api('/admin/bulkepin/raw?' + q)).data, null, 2); } catch (e) { PV.raw.out = fmtErr(e); } paint();
  }),
  pv_copy: () => { try { navigator.clipboard.writeText(PV.raw.out).then(() => toast(tt('تم النسخ'))); } catch { toast(tt('تعذّر النسخ'), true); } },
  pv_cfg: (b) => act(b, () => api('/admin/routing/config', { method: 'PUT', body: { disabledProviders: [...document.querySelectorAll('.pvdis:checked')].map((x) => x.value), minProfitUsd: $('#pv_minp').value.trim() } })),
  pv_edit: (b) => { const id = b.dataset.id; PV.edit = id ? { id, ...PV.rt.products[id] } : {}; paint(); },
  pv_cancel: () => { PV.edit = null; paint(); },
  pv_del: (b) => { if (confirm(tt('حذف هذا المنتج؟'))) act(b, () => post('/admin/routing/product/remove', { id: b.dataset.id })); },
  pv_save: (b) => guard(b, async () => {
    const offers = [];
    for (let i = 0; i < 3; i++) {
      const v = $('#pv_o' + i).value; if (!v) continue; const [prov, kind] = v.split('|'); let input = {};
      try { input = JSON.parse($('#pv_oi' + i).value.trim() || '{}'); } catch { return toast(tt('JSON غير صالح في العرض ') + (i + 1), true); }
      offers.push(prov === 'bulkepin' ? { provider: 'bulkepin', kind, input } : { provider: 'resellcodes', service: kind, input });
    }
    const body = { id: $('#pv_id').value.trim(), name: $('#pv_name').value.trim(), service: $('#pv_srv').value, mode: $('#pv_mode').value, offers }; const p = $('#pv_prov').value; if (p) body.provider = p;
    await api('/admin/routing/product', { method: 'PUT', body }); PV.edit = null; toast(tt('تم')); await pvLoad();
  }),
  pv_replay: (b) => act(b, () => post('/admin/webhooks/replay', { id: Number(b.dataset.id) })),
};

/* ===== unified catalog wizard: sync -> pick -> margin -> publish ===== */
const PVC_KINDS = { resellcodes: ['gift_cards', 'top_ups', 'game_keys'], bulkepin: ['giftcards', 'topups', 'gamekeys'] };
const PVC_KIND_LABEL = { all: 'كل الأقسام المتاحة', giftcards: 'بطاقات الهدايا', gift_cards: 'بطاقات الهدايا', topups: 'الشحن والتعبئة', top_ups: 'الشحن والتعبئة', gamekeys: 'مفاتيح الألعاب', game_keys: 'مفاتيح الألعاب' };
const PVC_KIND_ICON = { giftcards: '🎁', gift_cards: '🎁', topups: '📱', top_ups: '📱', gamekeys: '🎮', game_keys: '🎮' };
const PVC_TPL = [['telegram-stars', 'Telegram Stars'], ['telegram-premium', 'Telegram Premium'], ['steam-topup', 'Steam Top-up']];
const PVC = { prov: 'bulkepin', kind: 'all', q: '', groups: null, oq: '', op: '', offers: null, sugg: [], rate: 0, globalRule: { percent: 0, fixed_usd: 0 }, sel: new Set(), form: null, prev: null, prods: null, groupErrors: [] };
const pvcKey = (o) => [o.provider, o.kind, o.group_id, o.ext_id].join('|');
const pvcRef = (k) => { const [provider, kind, group_id, ext_id] = k.split('|'); return { provider, kind, group_id, ext_id }; };
const pvcMoney = (usd, lyd) => `$${esc(usd)}${lyd != null ? ` · ${esc(lyd)} د.ل` : ''}`;
async function pvcLoadAll() { const [p, o, rules] = await Promise.all([api('/admin/unified/products'), api('/admin/unified/offers?' + new URLSearchParams({ q: PVC.oq, provider: PVC.op })), api('/admin/list/pricing')]); PVC.prods = p.items; PVC.rate = p.rate; PVC.offers = o.offers; PVC.sugg = o.suggestions; PVC.globalRule = (rules || []).find(r => r.scope === 'global' && !(r.scope_key || '')) || { percent: 0, fixed_usd: 0 }; }
function pvcView() {
  if (!PVC.prods) return '<div class="empty">جارٍ تحميل الكتالوج…</div>';
  const g = PVC.groups;
  const active = PVC.prods.filter(p => p.enabled).length;
  const s1 = `<section class="pvc-hero"><div class="pvc-hero-copy"><span class="pvc-kicker">LAMHA · SMART CATALOG</span><h2>كتالوج لمحة الموحد</h2><p>اختَر المزود واجلب أقسامه المتاحة دفعة واحدة. راجع المنتجات والأسعار، حدّد ما تريده، ثم أكّد نشره في المتجر. لا شيء يُنشر دون موافقتك.</p></div><div class="pvc-stats"><div><b>${PVC.prods.length}</b><small>منتج موحد</small></div><div><b>${active}</b><small>مفعّل بالمتجر</small></div><div><b>${(PVC.offers || []).length}</b><small>عرض محمّل</small></div></div></section>
  <section class="pvc-panel"><div class="pvc-step-head"><span class="pvc-step">١</span><div><h3>جلب المنتجات من المزود</h3><p>اختر المزود. يمكنك جلب كل الأقسام المتاحة مرة واحدة أو البحث عن قسم محدد.</p></div></div>
    <div class="pvc-controls"><label class="fld"><span>المزود</span><select id="pvc_prov">${Object.keys(PVC_KINDS).map((k) => `<option value="${k}" ${PVC.prov === k ? 'selected' : ''}>${PV_LBL[k]}</option>`).join('')}</select></label>
    <label class="fld"><span>القسم</span><select id="pvc_kind"><option value="all" ${PVC.kind === 'all' ? 'selected' : ''}>كل الأقسام المتاحة</option>${PVC_KINDS[PVC.prov].map((k) => `<option value="${k}" ${PVC.kind === k ? 'selected' : ''}>${PVC_KIND_LABEL[k] || k}</option>`).join('')}</select></label>
    <label class="fld pvc-search"><span>ابحث عن منتج أو قسم</span><input id="pvc_q" value="${esc(PVC.q)}" placeholder="مثال: Apple, PUBG…" dir="auto"></label><button class="btn pvc-search-btn" data-a="pvc_search">جلب الأقسام</button></div>
    ${PVC.groupErrors?.length ? `<div class="note" style="margin-top:12px">تعذر جلب بعض الأقسام: ${PVC.groupErrors.map(esc).join(' · ')}</div>` : ''}${g ? `<div class="pvc-group-list">${g.length ? g.map((x) => `<article class="pvc-group-card ${x.parent_id ? 'is-child' : ''}"><div class="pvc-group-icon">${PVC_KIND_ICON[x.kind] || (x.parent_id ? '↳' : '▦')}</div><div class="pvc-group-info"><b dir="auto">${esc(x.name)}</b><small>${PVC_KIND_LABEL[x.kind] || x.kind || 'قسم'} · ${x.synced_at ? 'آخر جلب: ' + fmtDate(x.synced_at) : 'لم تُجلب عروضه بعد'}</small></div><button class="btn s" data-a="pvc_sync" data-id="${esc(x.id)}" data-kind="${esc(x.kind || PVC.kind)}" data-n="${esc(x.name)}">عرض المنتجات</button></article>`).join('') : '<div class="empty">لم نعثر على أقسام مطابقة. جرّب كلمة بحث أخرى.</div>'}</div>` : '<div class="pvc-hint">اختر المزود واضغط «جلب الأقسام» لعرض جميع الأقسام التي يدعمها الربط الحالي. بعض خدمات التسعير المباشر مثل Telegram وSteam تظهر كخدمات مستقلة ولا تحتاج جلب كتالوج.</div>'}
    <div class="pvc-utility"><button class="btn o" data-a="pvc_refresh">↻ تحديث الأسعار والتوفر</button><span>خدمات تُسعّر عند الطلب</span>${PVC_TPL.map(([k, l]) => `<button class="btn o" data-a="pvc_tpl" data-id="${k}">إضافة ${l}</button>`).join('')}</div></section>`;
  const sg = PVC.sugg.length ? `<section class="pvc-panel"><div class="pvc-step-head"><span class="pvc-step">★</span><div><h3>اقتراحات مطابقة بين المزودين</h3><p>راجع تطابق الدولة والعملة قبل اعتماد المنتج.</p></div></div><div class="pvc-suggestions">${PVC.sugg.map((s, i) => `<article class="pvc-suggest-card"><div class="pvc-suggest-title"><b dir="auto">${esc(s.offers[0].name)}</b><span class="tag ${s.verified ? 'ok' : 'pg'}">${s.verified ? 'تطابق مبدئي' : 'يحتاج مراجعة'}</span></div><div class="pvc-provider-prices">${s.offers.map((o) => `<span>${esc(PV_LBL[o.provider])}<b dir="ltr">$${esc(o.cost_usd)}</b>${o.available ? ' · متوفر' : ' · غير متوفر'}</span>`).join('')}</div><button class="btn s" data-a="pvc_from" data-i="${i}">مراجعة وإنشاء منتج</button></article>`).join('')}</div></section>` : '';
  const offers = PVC.offers || [];
  const s2 = `<section class="pvc-panel"><div class="pvc-step-head"><span class="pvc-step">٢</span><div><h3>المنتجات والأسعار <span class="pvc-count">${offers.length}</span></h3><p>اختر العروض التي تريد اعتمادها. المنتجات المتطابقة من أكثر من مزود يمكن مقارنتها هنا.</p></div></div><div class="pvc-filterbar"><input id="pvc_oq" placeholder="ابحث داخل العروض…" value="${esc(PVC.oq)}" dir="auto"><select id="pvc_op"><option value="">كل المزودين</option>${['resellcodes', 'bulkepin'].map((k) => `<option value="${k}" ${PVC.op === k ? 'selected' : ''}>${PV_LBL[k]}</option>`).join('')}</select><button class="btn o s" data-a="pvc_filter">تصفية</button><button class="btn o s" data-a="pvc_compare">مقارنة الأسعار</button></div>
    ${offers.length ? `<div class="pvc-offer-list">${offers.map((o) => `<label class="pvc-offer ${PVC.sel.has(pvcKey(o)) ? 'selected' : ''}"><input type="checkbox" data-a="pvc_sel" data-k="${esc(pvcKey(o))}" ${PVC.sel.has(pvcKey(o)) ? 'checked' : ''}><span class="pvc-check"></span><span class="pvc-offer-main"><b dir="auto">${esc(o.name)}</b><small>${esc(PV_LBL[o.provider])} · ${esc(o.group_name)}${o.stock != null ? ' · المخزون ' + esc(o.stock) : ''}</small></span><span class="pvc-offer-price"><b dir="ltr">$${esc(o.cost_usd)}</b><small class="${o.available ? 'is-available' : 'is-unavailable'}">${o.available ? 'متوفر' : 'غير متوفر'}</small></span></label>`).join('')}</div>` : '<div class="pvc-hint">لا توجد عروض في القائمة بعد. ارجع للخطوة الأولى واجلب منتجات أحد الأقسام.</div>'}
    <button class="btn w pvc-select-action" data-a="pvc_form" ${PVC.sel.size ? '' : 'disabled'}>متابعة واعتماد المحدد (${PVC.sel.size})</button></section>`;
  const f = PVC.form; const pr = PVC.prev;
  const s3 = f ? `<section class="pvc-panel pvc-publish-panel"><div class="pvc-step-head"><span class="pvc-step">٣</span><div><h3>مراجعة السعر والنشر</h3><p>تأكد من الاسم والتكلفة قبل إضافة المنتج للمتجر.</p></div></div>
    <label class="fld"><span>اسم المنتج الظاهر للزبون</span><input id="pvc_name" value="${esc(f.name)}"></label>
    <div class="pvc-margin-info"><b>التسعير العام</b><span>سيستخدم المنتج قاعدة الربح العامة المحفوظة في إعدادات التسعير.</span></div>
    ${f.template ? '<div class="pvc-hint">هذا المنتج يعتمد على عرض سعر حي وقت الشراء، والكمية يحددها الزبون.</div>' : ''}
    ${pr ? `<div class="pvc-price-preview"><div><small>سعر الزبون المتوقع</small><b>${pvcMoney(pr.customer_price_usd, pr.customer_price_lyd)}</b></div><div><small>الربح المتوقع</small><b>$${esc(pr.profit_usd)}</b></div>${pr.offers.map((o) => `<small>${esc(PV_LBL[o.provider])}: تكلفة $${esc(o.cost_usd)} ← بيع ${pvcMoney(o.sell_usd, o.sell_lyd)}${o.available ? '' : ' · غير متوفر'}</small>`).join('')}</div>` : ''}
    <div class="pvc-actions">${f.template ? '' : '<button class="btn o" data-a="pvc_prev">معاينة السعر</button>'}<button class="btn" data-a="pvc_pub">تأكيد ونشر المنتج</button><button class="btn o" data-a="pvc_cancel">إلغاء</button></div></section>` : '';
  const s4 = `<section class="pvc-panel"><div class="pvc-step-head"><span class="pvc-step">٤</span><div><h3>منتجات المتجر <span class="pvc-count">${PVC.prods.length}</span></h3><p>تحكم في التفعيل والتوجيه ومراجعة عروض كل منتج.</p></div></div>${PVC.prods.length ? `<div class="pvc-products">${PVC.prods.map((p) => `<article class="pvc-product-card"><div class="pvc-product-top"><div class="pvc-product-mark">▣</div><div class="pvc-product-title"><b dir="auto">${esc(p.name)}</b><small dir="ltr">${esc(p.id)} · ${esc(p.service)}</small></div><span class="tag ${p.enabled ? 'ok' : 'bad'}">${p.enabled ? 'مفعّل' : 'موقوف'}</span></div><div class="pvc-product-offers">${p.offers.map((o) => `<span>${esc(PV_LBL[o.provider] || o.provider)} <b dir="ltr">${o.cost_usd ? '$' + esc(o.cost_usd) : '—'}</b>${o.available === false ? ' · غير متوفر' : ''}</span>`).join('')}</div><div class="pvc-product-controls"><button class="btn s ${p.enabled ? 'o' : ''}" data-a="pvc_toggle" data-id="${esc(p.id)}" data-on="${p.enabled ? 0 : 1}">${p.enabled ? 'إيقاف المنتج' : 'تفعيل المنتج'}</button><select id="pvm_${esc(p.id)}">${[['auto', 'تلقائي · الأرخص'], ['pinned', 'مزود ثابت'], ['manual', 'يدوي'], ['disabled', 'معطّل']].map(([k, l]) => `<option value="${k}" ${p.mode === k ? 'selected' : ''}>${l}</option>`).join('')}</select><select id="pvp_${esc(p.id)}">${[...new Set(p.offers.map((o) => o.provider))].map((k) => `<option value="${k}" ${p.provider === k ? 'selected' : ''}>${esc(PV_LBL[k] || k)}</option>`).join('')}</select><button class="btn s" data-a="pvc_mode" data-id="${esc(p.id)}">حفظ التوجيه</button></div></article>`).join('')}</div>` : '<div class="pvc-hint">لا توجد منتجات منشورة حتى الآن. المنتجات لا تظهر للزبائن إلا بعد إضافتها وتفعيلها.</div>'}</section>`;
  const global = `<section class="pvc-global"><div><b>هامش الربح العام</b><small>يُطبّق على المنتجات الموحدة ما لم تخصص قاعدة مستقلة لاحقاً.</small></div><label><span>النسبة %</span><input id="pvc_global_pct" value="${esc(PVC.globalRule?.percent ?? 0)}" inputmode="decimal" dir="ltr"></label><label><span>ربح ثابت USD</span><input id="pvc_global_fix" value="${esc(PVC.globalRule?.fixed_usd ?? 0)}" inputmode="decimal" dir="ltr"></label><button class="btn s" data-a="pvc_global_save">حفظ الربح العام</button></section>`;
  return s1 + global + sg + s2 + s3 + s4;
}
const pvcFormVals = () => ({ name: $('#pvc_name').value.trim(), percent: String(PVC.globalRule?.percent ?? 0), fixed: String(PVC.globalRule?.fixed_usd ?? 0) });
const PVCH = {
  pvc_search: (b) => guard(b, async () => { PVC.prov = $('#pvc_prov').value; PVC.kind = $('#pvc_kind').value; PVC.q = $('#pvc_q').value.trim(); PVC.groupErrors = []; const kinds = PVC.kind === 'all' ? PVC_KINDS[PVC.prov] : [PVC.kind]; const results = await Promise.allSettled(kinds.map(async kind => ({ kind, groups: (await api('/admin/unified/groups?' + new URLSearchParams({ provider: PVC.prov, kind, q: PVC.q }))).groups || [] }))); PVC.groups = []; results.forEach((r, i) => { if (r.status === 'fulfilled') PVC.groups.push(...r.value.groups.map(g => ({ ...g, kind: r.value.kind }))); else PVC.groupErrors.push(`${PVC_KIND_LABEL[kinds[i]] || kinds[i]}: ${fmtErr(r.reason)}`); }); if (PVC.groupErrors.length) toast('بعض الأقسام لم تُجلب؛ راجع رسالة الخطأ أسفل النتائج', true); paint(); }),
  pvc_sync: (b) => guard(b, async () => { const kind = b.dataset.kind || PVC.kind; const r = await api('/admin/unified/sync', { method: 'POST', body: { provider: PVC.prov, kind, group_id: b.dataset.id, name: b.dataset.n } }); toast(tt('تم جلب العروض: ') + r.count); await pvcLoadAll(); const kinds = PVC.kind === 'all' ? PVC_KINDS[PVC.prov] : [PVC.kind]; const results = await Promise.allSettled(kinds.map(async k => ({ kind: k, groups: (await api('/admin/unified/groups?' + new URLSearchParams({ provider: PVC.prov, kind: k, q: PVC.q }))).groups || [] }))); PVC.groups = results.filter(x => x.status === 'fulfilled').flatMap(x => x.value.groups.map(g => ({ ...g, kind: x.value.kind }))); paint(); }),
  pvc_refresh: (b) => guard(b, async () => { const r = await api('/admin/unified/refresh', { method: 'POST', body: {} }); toast(tt('تم تحديث مجموعات: ') + r.refreshed); await pvcLoadAll(); paint(); }),
  pvc_filter: (b) => guard(b, async () => { PVC.oq = $('#pvc_oq').value.trim(); PVC.op = $('#pvc_op').value; await pvcLoadAll(); paint(); }),
  pvc_global_save: (b) => guard(b, async () => { const percent = $('#pvc_global_pct').value.trim(), fixed_usd = $('#pvc_global_fix').value.trim(), num = /^\d{1,5}(\.\d{1,2})?$/; if (!num.test(percent) || !num.test(fixed_usd)) return toast('أدخل أرقاماً صحيحة للربح', true); await api('/admin/pricing', { method: 'PUT', body: { scope: 'global', scope_key: '', percent, fixed_usd } }); await pvcLoadAll(); toast('تم حفظ هامش الربح العام'); paint(); }),
  pvc_compare: (b) => guard(b, async () => { PVC.oq = $('#pvc_oq').value.trim(); PVC.op = ''; await pvcLoadAll(); toast('تم تحديث المقارنة بين العروض المجلوبة'); paint(); }),
  pvc_sel: (b) => { const k = b.dataset.k; if (PVC.sel.has(k)) PVC.sel.delete(k); else PVC.sel.add(k); const x = $('[data-a=pvc_form]'); if (x) { x.disabled = !PVC.sel.size; x.textContent = tt('إنشاء منتج موحد من المحدد') + ` (${PVC.sel.size})`; } },
  pvc_from: (b) => { const s = PVC.sugg[Number(b.dataset.i)]; PVC.sel = new Set(s.offers.map(pvcKey)); PVC.form = { name: s.offers[0].name, percent: String(PVC.globalRule?.percent ?? 0), fixed: String(PVC.globalRule?.fixed_usd ?? 0) }; PVC.prev = null; paint(); },
  pvc_form: () => { const first = (PVC.offers || []).find((o) => PVC.sel.has(pvcKey(o))); PVC.form = { name: first ? first.name : '', percent: String(PVC.globalRule?.percent ?? 0), fixed: String(PVC.globalRule?.fixed_usd ?? 0) }; PVC.prev = null; paint(); },
  pvc_tpl: (b) => { const t = PVC_TPL.find((x) => x[0] === b.dataset.id); PVC.form = { name: t[1], percent: String(PVC.globalRule?.percent ?? 0), fixed: String(PVC.globalRule?.fixed_usd ?? 0), template: t[0] }; PVC.prev = null; paint(); },
  pvc_cancel: () => { PVC.form = null; PVC.prev = null; paint(); },
  pvc_prev: (b) => guard(b, async () => { Object.assign(PVC.form, pvcFormVals()); PVC.prev = await post('/admin/unified/preview', { offers: [...PVC.sel].map(pvcRef), percent: PVC.form.percent, fixed_usd: PVC.form.fixed }); paint(); }),
  pvc_pub: (b) => guard(b, async () => { const v = pvcFormVals(); Object.assign(PVC.form, v); const body = { name: v.name, percent: v.percent, fixed_usd: v.fixed, use_global: true }; if (PVC.form.template) body.template = PVC.form.template; else body.offers = [...PVC.sel].map(pvcRef); await post('/admin/unified/publish', body); toast(tt('تم نشر المنتج')); PVC.form = null; PVC.prev = null; PVC.sel = new Set(); await pvcLoadAll(); paint(); }),
  pvc_toggle: (b) => guard(b, async () => { await post('/admin/unified/product', { id: b.dataset.id, enabled: b.dataset.on === '1' }); await pvcLoadAll(); paint(); }),
  pvc_margin: (b) => { const cur = PVC.prods.find((p) => p.id === b.dataset.id); const pct = prompt(tt('نسبة الربح %'), cur?.percent ?? '5'); if (pct === null) return; const fx = prompt(tt('ربح ثابت (USD)'), cur?.fixed_usd ?? '0'); if (fx === null) return; guard(b, async () => { await post('/admin/unified/product', { id: b.dataset.id, percent: pct.trim(), fixed_usd: fx.trim() }); toast(tt('تم')); await pvcLoadAll(); paint(); }); },
  pvc_mode: (b) => guard(b, async () => { const id = b.dataset.id; const mode = document.getElementById('pvm_' + id).value; await post('/admin/unified/product', { id, mode, provider: document.getElementById('pvp_' + id).value }); toast(tt('تم')); await pvcLoadAll(); paint(); }),
};
document.addEventListener('change', (e) => { if (e.target.id === 'pvc_prov') { PVC.prov = e.target.value; PVC.kind = 'all'; PVC.groups = null; paint(); } else if (e.target.id === 'pvc_kind') PVC.kind = e.target.value; });
const H = {
  ...PVH,
  ...PVCH,
  lang: () => setLang(nextLang()),
  ovclose: (b, e) => { if (e.target === b) closeM(); },
  close: closeM,
  out: async () => { await auth.logout(); A.me = null; paint(); },
  login: (b) => guard(b, async () => {
    const em = $('#em').value.trim();
    const pw = $('#pw').value;
    if (!em || !pw) return toast('أدخل البريد الإلكتروني وكلمة المرور', true);
    await auth.login(em, pw);
    await boot(true);
  }),
  retry: () => load(),
  tab: (b) => { A.tab = b.dataset.k; A.drawer = false; load(); },
  drawer: () => { A.drawer = !A.drawer; paint(); },
  pc_cats: async () => {
    PC.service = $('#pc_srv')?.value || PC.service; PC.q = $('#pc_q')?.value.trim() || ''; PC.f = ''; PC.show = 40;
    PC.err = ''; PC.loading = true; PC.catId = ''; PC.offers = []; PC.cats = []; PC.stats = []; paint();
    const targets = PC.service === 'all' ? SVC_LIST.map((x) => x[0]) : [PC.service];
    const res = await Promise.allSettled(targets.map(async (srv) => { const qs = new URLSearchParams({ service: srv }); if (PC.q) qs.set('q', PC.q); const r = await api(`/admin/provider/categories?${qs}`); return { srv, r }; }));
    for (const x of res) if (x.status === 'fulfilled') { const { srv, r } = x.value; PC.cats.push(...(r.items || []).map((c) => ({ ...c, service: srv }))); PC.stats.push({ service: srv, shown: (r.items || []).length, total: r.total, complete: r.complete }); }
    PC.err = res.map((x, i) => (x.status === 'rejected' ? `${targets[i]}: ${fmtErr(x.reason)}` : '')).filter(Boolean).join(' | ') || (PC.cats.length ? '' : tt('لا توجد تصنيفات مطابقة'));
    PC.loading = false; paint();
  },
  pc_more: () => { PC.show += 60; paint(); },
  cs_more: () => { PC.shop.show += 100; paint(); },
  cs_load: async () => { await csLoad($('#cs_srv')?.value || PC.shop.service); },
  cs_sync: (b) => guard(b, async () => {
    const srv = $('#cs_srv')?.value || PC.shop.service; PC.shop.service = srv; PC.shop.msg = ''; PC.shop.loading = true; paint();
    try { const r = await api('/admin/catalog/sync', { method: 'POST', body: { service: srv } }); PC.shop.msg = `تمت المزامنة: ${r.fetched} من ${r.total} (جديد: ${r.added})${r.complete ? '' : ' — ' + tt('لم يُجلب الكل: أعد المزامنة')}`; }
    catch (e) { PC.shop.msg = fmtErr(e); }
    await csLoad(srv);
  }),
  cs_vis: (b) => guard(b, async () => { const v = b.dataset.v === '1'; await api('/admin/catalog/visible', { method: 'POST', body: { service: PC.shop.service, ids: [b.dataset.id], visible: v } }); const c = PC.shop.items.find((x) => x.id === b.dataset.id); if (c) c.visible = v; paint(); }),
  cs_bulk: (b) => guard(b, async () => {
    const v = b.dataset.v === '1'; const q = PC.shop.f.trim().toLowerCase(); const all = (q ? PC.shop.items.filter((c) => (c.id + ' ' + c.name).toLowerCase().includes(q)) : PC.shop.items).filter((c) => c.visible !== v);
    if (!all.length) return toast('لا يوجد ما يتغير');
    if (!confirm(tt(`${v ? 'إظهار' : 'إخفاء'} ${all.length} تصنيف؟`))) return;
    for (let i = 0; i < all.length; i += 500) await api('/admin/catalog/visible', { method: 'POST', body: { service: PC.shop.service, ids: all.slice(i, i + 500).map((c) => c.id), visible: v } });
    for (const c of all) c.visible = v; paint();
  }),
  pc_offers: async (b) => { PC.catId = b.dataset.id; PC.offSrv = b.dataset.srv; await pcLoadOffers(); },
  pc_rule: (b) => guard(b, async () => {
    const i = b.dataset.i; const percent = $(`#rp_${i}`)?.value.trim(), fixed_usd = $(`#rf_${i}`)?.value.trim(); const num = /^\d{1,5}(\.\d{1,2})?$/;
    if (!num.test(percent) || !num.test(fixed_usd)) return toast(tt('قيمة غير صالحة (أرقام فقط، حتى منزلتين عشريتين)'), true);
    await api('/admin/pricing', { method: 'PUT', body: { scope: b.dataset.scope, scope_key: b.dataset.key, percent, fixed_usd } }); toast(tt('تم حفظ الربح')); await pcLoadRules(); if (PC.catId) await pcLoadOffers(); else paint();
  }),
  pc_bulk: (b) => { const percent = $('#bulk_pct')?.value.trim(), fixed_usd = $('#bulk_fix')?.value.trim(); const num = /^\d{1,5}(\.\d{1,2})?$/;
    if (!num.test(percent) || !num.test(fixed_usd)) return toast(tt('قيمة غير صالحة (أرقام فقط، حتى منزلتين عشريتين)'), true);
    if (confirm(tt('تطبيق هذه النسبة على كل عروض التصنيف؟') + ' (' + PC.offers.length + ')')) guard(b, async () => { await api('/admin/pricing/bulk', { method: 'POST', body: { keys: PC.offers.map((o) => o.pid), percent, fixed_usd } }); toast(tt('تم حفظ الربح')); await pcLoadOffers(); }); },
  pc_price: (b) => guard(b, async () => {
    const i = b.dataset.idx; const percent = $(`#pct_${i}`)?.value.trim(), fixed_usd = $(`#fix_${i}`)?.value.trim(); const num = /^\d{1,5}(\.\d{1,2})?$/;
    if (!num.test(percent) || !num.test(fixed_usd)) return toast(tt('قيمة غير صالحة (أرقام فقط، حتى منزلتين عشريتين)'), true);
    await api('/admin/pricing', { method: 'PUT', body: { scope: 'product', scope_key: b.dataset.pid, percent, fixed_usd } }); toast(tt('تم حفظ الربح')); await pcLoadOffers();
  }),
  pc_rm: (b) => { if (confirm(tt('إزالة قاعدة هذا المنتج؟ سيعود لقاعدة الخدمة أو العامة.'))) guard(b, async () => { await api('/admin/pricing/remove', { method: 'POST', body: { scope: 'product', scope_key: b.dataset.pid } }); toast(tt('تمت الإزالة')); await pcLoadOffers(); }); },
  o_sync: (b) => act(b, () => post(`/admin/orders/${b.dataset.id}/sync`)),
  o_fail: (b) => { if (confirm(tt('تأكيد: فشل الطلب واسترداد المبلغ لمحفظة العميل؟'))) act(b, () => post(`/admin/orders/${b.dataset.id}/fail`)); },
  o_cands: (b) => guard(b, async () => {
    const r = await api(`/admin/orders/${b.dataset.id}/candidates`);
    modal(`<h3>مطابقة طلب المزود<button data-a="close">${ic('x')}</button></h3><div class="mut" style="margin-bottom:8px">${r.note === 'ambiguous_do_not_guess' ? 'عدة طلبات متشابهة: لا تربط إلا بعد التأكد من لوحة المزود.' : r.note === 'none_found' ? 'لا يوجد طلب مطابق (السعر والنوع والوقت). تحقق من لوحة المزود قبل أي استرداد.' : 'تطابق واحد: تأكد منه قبل الربط.'}</div>${r.candidates.map((c) => `<div class="row"><div class="g"><b>#${esc(c.number)}</b> ${esc(c.name || '')}<div class="mut">${esc(c.type)} · ${esc(c.status)} · $${esc(c.charged_usd)} · ${fmtDate(c.created_at)}</div></div><button class="btn s" data-a="o_link" data-id="${esc(b.dataset.id)}" data-n="${esc(c.number)}">ربط</button></div>`).join('')}`);
  }),
  o_link: (b) => { closeM(); act(b, () => post(`/admin/orders/${b.dataset.id}/link`, { number: b.dataset.n })); },
  o_processing: (b) => act(b, () => post(`/admin/orders/${b.dataset.id}/processing`)),
  o_complete: (b) => act(b, () => post(`/admin/orders/${b.dataset.id}/complete`)),
  v_view: (b) => guard(b, async () => { const r = await api(`/admin/verifications/${b.dataset.id}/document`); window.open(r.url, '_blank', 'noopener'); }),
  v_ok: (b) => act(b, () => post(`/admin/verifications/${b.dataset.id}`, { decision: 'approve' })),
  v_no: (b) => { const note = prompt(tt('سبب الرفض (يظهر للعميل):')) ?? null; if (note !== null) act(b, () => post(`/admin/verifications/${b.dataset.id}`, { decision: 'reject', note })); },
  t_close: (b) => act(b, () => post(`/admin/tickets/${b.dataset.id}/close`)),
  set_save: (b) => act(b, () => api('/admin/settings', { method: 'PUT', body: { key: b.dataset.id, value: $('#s_' + b.dataset.id).value } })),
  p_save: (b) => act(b, () => api('/admin/pricing', { method: 'PUT', body: { scope: $('#p_scope').value, scope_key: $('#p_key').value.trim(), percent: $('#p_pct').value, fixed_usd: $('#p_fix').value } })),
  sv_en: (b) => { const r = A.data.find((x) => x.key === b.dataset.id); act(b, () => api('/admin/services', { method: 'PUT', body: { key: r.key, enabled: !r.enabled } })); },
  sv_ver: (b) => { const r = A.data.find((x) => x.key === b.dataset.id); act(b, () => api('/admin/services', { method: 'PUT', body: { key: r.key, requires_verification: !r.requires_verification } })); },
  st_add: (b) => act(b, () => api('/admin/staff', { method: 'PUT', body: { user_id: $('#st_id').value.trim(), permissions: [...document.querySelectorAll('.stp:checked')].map((x) => x.value) } })),
  st_rm: (b) => { if (confirm(tt('حذف هذا المشرف؟'))) act(b, () => api('/admin/staff', { method: 'PUT', body: { user_id: b.dataset.id, remove: true } })); },
};

document.addEventListener('lamha:lang', () => { closeM(); paint(); });
document.addEventListener('lamha:expired', () => { A.me = null; closeM(); paint(); toast(tt('انتهت الجلسة، سجّل الدخول من جديد'), true); });
document.addEventListener('input', (e) => { if (e.target.id === 'cs_f') { const pos = e.target.selectionStart; PC.shop.f = e.target.value; PC.shop.show = 60; paint(); const el = $('#cs_f'); if (el) { el.focus(); try { el.setSelectionRange(pos, pos); } catch { /* ignore */ } } return; } if (e.target.id !== 'pc_f') return; const pos = e.target.selectionStart; PC.f = e.target.value; PC.show = 40; paint(); const el = $('#pc_f'); if (el) { el.focus(); try { el.setSelectionRange(pos, pos); } catch { /* ignore */ } } });
document.addEventListener('click', (e) => { const b = e.target.closest('[data-a]'); if (b && H[b.dataset.a]) H[b.dataset.a](b, e); });

async function boot(fromLogin = false) {
  if (!S) return paint();
  try {
    A.me = await api('/me');
  } catch (e) {
    A.me = null;
    if (fromLogin) {
      toast('تم تسجيل الدخول لكن فشل التحقق من الحساب (/me): ' + (e?.error || e?.message || e?.status || 'خطأ'), true);
      paint();
      return;
    }
    setSession(null);
  }
  const first = TABS.find(([, , p]) => can(p));
  if (first) A.tab = first[0];
  paint();
  if (A.me?.staff && first) load();
}

boot();
