import axios from 'axios';

function getConfig() {
  const apiKey = process.env.PAYABLI_API_KEY;
  const entry = process.env.PAYABLI_ENTRY;
  const baseURL = process.env.PAYABLI_BASE_URL ?? 'https://api-qa.payabli.com';

  if (!apiKey) throw new Error('Missing PAYABLI_API_KEY environment variable.');
  if (!entry) throw new Error('Missing PAYABLI_ENTRY environment variable.');

  return { apiKey, entry, baseURL };
}

function headers(apiKey) {
  return {
    requestToken: apiKey,
    'Content-Type': 'application/json',
  };
}

/**
 * Create an invoice in Payabli.
 * @returns {Promise<number>} The new invoice ID.
 */
export async function createInvoice(customer, items, invoiceNumber) {
  const { apiKey, entry, baseURL } = getConfig();

  const customerData = {
    firstName: customer.firstName,
    lastName: customer.lastName,
  };
  if (customer.customerId) customerData.customerId = customer.customerId;
  if (customer.email) customerData.email = customer.email;

  const body = {
    customerData,
    invoiceData: {
      invoiceNumber,
      items: items.map((item) => ({
        itemProductCode: null,
        itemProductName: item.description ?? '',
        itemDescription: item.description ?? '',
        itemCommodityCode: null,
        itemUnitOfMeasure: null,
        itemCost: item.unitCost ?? 0,
        itemQty: item.quantity ?? 1,
        itemMode: 1,
        itemCategories: null,
        itemTotalAmount: item.unitCost * item.quantity ?? 0,
        itemTaxAmount: null,
        itemTaxRate: null,
      })),
    },
  };

  let data;
  try {
    ({ data } = await axios.post(`${baseURL}/api/Invoice/${entry}`, body, {
      headers: headers(apiKey),
    }));
  } catch (err) {
    const resp = err.response?.data;
    throw new Error(`Payabli Invoice creation failed (${err.response?.status}): ${JSON.stringify(resp)}`);
  }

  if (!data.isSuccess) {
    throw new Error(`Payabli Invoice creation failed: ${data.responseText ?? JSON.stringify(data)}`);
  }

  return data.responseData;
}

/**
 * Create a hosted payment link for a given invoice ID.
 * @returns {Promise<string>} The new payment link ID.
 */
export async function createPaymentLink(invoiceId, email) {
  const { apiKey, baseURL } = getConfig();

  const params = {};
  if (email) params.mail2 = email;

  const body = {
    contactUs: {
      emailLabel: 'Email',
      enabled: true,
      header: 'Contact Us',
      order: 0,
      paymentIcons: true,
      phoneLabel: 'Phone',
    },
    invoices: {
      enabled: true,
      invoiceLink: { enabled: true, label: 'View Invoice', order: 0 },
      order: 0,
      viewInvoiceDetails: { enabled: true, label: 'Invoice Details', order: 0 },
    },
    logo: { enabled: true, order: 0 },
    messageBeforePaying: { enabled: true, label: 'Please review your payment details', order: 0 },
    notes: { enabled: true, header: 'Additional Notes', order: 0, placeholder: '', value: '' },
    page: { description: 'Complete your payment securely', enabled: true, header: 'Payment Page', order: 0 },
    paymentButton: { enabled: true, label: 'Pay Now', order: 0 },
    paymentMethods: {
      allMethodsChecked: true,
      enabled: true,
      header: 'Payment Methods',
      methods: { amex: true, applePay: true, discover: true, eCheck: true, mastercard: true, visa: true },
      order: 0,
    },
    payor: {
      enabled: true,
      fields: [{ display: true, fixed: true, identifier: true, label: 'Full Name', name: 'fullName', order: 0, required: true, validation: 'alpha', value: '', width: 0 }],
      header: 'Payor Information',
      order: 0,
    },
    review: { enabled: true, header: 'Review Payment', order: 0 },
  };

  const url = `${baseURL}/api/PaymentLink/${invoiceId}`;
  console.log(`    [debug] POST ${url} params=${JSON.stringify(params)}`);

  let data;
  try {
    ({ data } = await axios.post(url, body, {
      headers: headers(apiKey),
      params,
    }));
  } catch (err) {
    console.log(`    [debug] PaymentLink error: ${err.message}`);
    console.log(`    [debug] PaymentLink response: ${JSON.stringify(err.response?.data)}`);
    const detail = err.response?.data ?? err.message;
    throw new Error(`Payabli PaymentLink creation failed (${err.response?.status ?? 'network'}): ${JSON.stringify(detail)}`);
  }

  console.log(`    [debug] PaymentLink response: ${JSON.stringify(data)}`);

  if (!data.isSuccess) {
    throw new Error(`Payabli PaymentLink creation failed: ${data.responseText ?? JSON.stringify(data)}`);
  }

  return data.responseData;
}

/**
 * Search for an existing customer record by name.
 * Uses the (ct) "contains" operator for forgiving partial-name matching.
 * @returns {Promise<{customerId: string, email: string|null}|null>} First match, or null.
 */
export async function searchCustomer(firstName, lastName) {
  const { apiKey, entry, baseURL } = getConfig();

  try {
    const fullName = `${firstName} ${lastName}`.trim();
    const { data } = await axios.get(`${baseURL}/api/Query/customers/${entry}`, {
      headers: headers(apiKey),
      params: {
        'name(eq)': fullName,
        limitRecord: 5,
        fromRecord: 0,
      },
    });

    const records = data?.Records ?? data?.records ?? [];
    if (!records.length) return null;

    const match = records[0];
    const matchedName = `${match.Firstname ?? match.firstname ?? ''} ${match.Lastname ?? match.lastname ?? ''}`.trim();
    const matchedEmail = match.Email ?? match.email ?? null;
    process.stderr.write(`    [debug] customerName(eq)="${fullName}" → matched "${matchedName}" (${matchedEmail}) [${records.length} result(s)]\n`);

    return {
      customerId: match.CustomerId ?? match.customerId ?? null,
      email: matchedEmail,
      firstName: match.Firstname ?? match.firstname ?? firstName,
      lastName: match.Lastname ?? match.lastname ?? lastName,
    };
  } catch (err) {
    const status = err.response?.status;
    const detail = err.response?.data?.responseText ?? err.response?.data ?? err.message;
    // Customer lookup is best-effort — warn and continue rather than crashing
    process.stderr.write(`  [warn] Customer lookup failed (${status ?? 'network error'}): ${JSON.stringify(detail)}\n`);
    return null;
  }
}

/**
 * Send a payment link via email.
 * @returns {Promise<string>} The payment link URL.
 */
export async function sendPaymentLink(linkId) {
  const { apiKey, baseURL } = getConfig();

  let data;
  try {
    ({ data } = await axios.post(`${baseURL}/api/PaymentLink/push/${linkId}`, {
      headers: headers(apiKey),
    }));
  } catch (err) {
    const detail = err.response?.data?.responseText ?? err.response?.data ?? err.message;
    throw new Error(`Payabli send payment link failed (${err.response?.status}): ${JSON.stringify(detail)}`);
  }

  if (!data.isSuccess) {
    throw new Error(`Payabli send payment link failed: ${data.responseText ?? JSON.stringify(data)}`);
  }

  return data.responseData ?? linkId;
}
