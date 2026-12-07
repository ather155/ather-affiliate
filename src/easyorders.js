'use strict';

/**
 * عميل EasyOrders API لاستيراد منتجات متجر التاجر.
 * المصادقة بهيدر Api-Key على api.easy-orders.net فقط، بدون متابعة تحويلات.
 */

const BASE = 'https://api.easy-orders.net/api/v1/external-apps';

async function callApi(fetchImpl, apiKey, path) {
  const res = await fetchImpl(`${BASE}${path}`, {
    method: 'GET',
    headers: { 'Api-Key': apiKey, Accept: 'application/json' },
    redirect: 'error',
    signal: AbortSignal.timeout(30000),
  });
  let payload = null;
  try { payload = await res.json(); } catch { payload = null; }
  return { status: res.status, payload };
}

function mapDetail(x) {
  const colors = [];
  for (const variation of x.variations || []) {
    if ((variation.name || '').includes('لون')) {
      for (const prop of variation.props || []) if (prop.name) colors.push(prop.name.trim());
    }
  }
  return {
    externalId: x.id,
    name: (x.name || '').trim(),
    slug: x.slug || '',
    price: x.price,
    salePrice: x.sale_price || null,
    thumb: x.thumb || '',
    hidden: Boolean(x.hidden),
    quantity: x.quantity,
    colors,
    images: Array.isArray(x.images) ? x.images : [],
    source: 'easyorders',
  };
}

/** يسحب كل منتجات المتجر بتفاصيلها (سعر البيع، الألوان، الصور). */
async function fetchStoreProducts(fetchImpl, apiKey) {
  const list = await callApi(fetchImpl, apiKey, '/products');
  if (list.status === 401 || list.status === 403) {
    const err = new Error('مفتاح API غير صحيح أو بدون صلاحية قراءة المنتجات');
    err.status = 401;
    throw err;
  }
  if (list.status !== 200 || !Array.isArray(list.payload)) {
    const err = new Error(`تعذر قراءة منتجات المتجر من EasyOrders (HTTP ${list.status})`);
    err.status = 502;
    throw err;
  }
  const products = [];
  for (const item of list.payload.slice(0, 500)) {
    const detail = await callApi(
      fetchImpl, apiKey,
      `/products/${encodeURIComponent(item.id)}?join=Variations.Props,Variants.VariationProps`,
    );
    products.push(mapDetail(detail.status === 200 && detail.payload ? detail.payload : item));
  }
  return {
    storeId: (list.payload[0] && list.payload[0].store_id) || null,
    products,
  };
}

module.exports = { fetchStoreProducts, mapDetail, BASE };
