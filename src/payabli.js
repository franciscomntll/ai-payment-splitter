import axios from 'axios';

function getConfig() {
  const apiKey = process.env.PAYABLI_API_KEY;
  const entry = process.env.PAYABLI_ENTRY;
  const baseURL = process.env.PAYABLI_BASE_URL ?? 'https://api-sandbox.payabli.com';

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
export async function createInvoice(customer, items) {
  const { apiKey, entry, baseURL } = getConfig();

  const body = {
    customerData: {
      firstName: customer.firstName,
      lastName: customer.lastName,
      ...(customer.email && { email: customer.email }),
    },
    invoiceData: {
      items: items.map((item) => ({
        itemProductName: item.description,
        itemDescription: item.description,
        itemCost: item.unitCost,
        itemQty: item.quantity,
        itemMode: 1,
      })),
    },
  };

  const { data } = await axios.post(`${baseURL}/api/Invoice/${entry}`, body, {
    headers: headers(apiKey),
  });

  if (!data.isSuccess) {
    throw new Error(`Payabli Invoice creation failed: ${data.responseText ?? JSON.stringify(data)}`);
  }

  return data.responseData;
}

/**
 * Create a hosted payment link for a given invoice ID.
 * @returns {Promise<string>} The new payment link ID.
 */
export async function createPaymentLink(invoiceId) {
  const { apiKey, baseURL } = getConfig();

  const { data } = await axios.post(`${baseURL}/api/PaymentLink/${invoiceId}`, {}, {
    headers: headers(apiKey),
  });

  if (!data.isSuccess) {
    throw new Error(`Payabli PaymentLink creation failed: ${data.responseText ?? JSON.stringify(data)}`);
  }

  return data.responseData;
}

/**
 * Send a payment link via email.
 * @returns {Promise<string>} The payment link URL.
 */
export async function sendPaymentLink(linkId, email) {
  const { apiKey, baseURL } = getConfig();

  const body = {
    channel: 'email',
    ...(email && { additionalEmails: [email] }),
  };

  const { data } = await axios.post(`${baseURL}/api/PaymentLink/push/${linkId}`, body, {
    headers: headers(apiKey),
  });

  if (!data.isSuccess) {
    throw new Error(`Payabli send payment link failed: ${data.responseText ?? JSON.stringify(data)}`);
  }

  return data.responseData ?? linkId;
}
