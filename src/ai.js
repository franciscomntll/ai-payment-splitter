import Anthropic from '@anthropic-ai/sdk';

const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

const extractInvoiceTool = {
  name: 'extract_invoice',
  description:
    'Extract structured invoice details from a natural-language request. ' +
    'Parse the customer name, email, line items with costs, and whether the user wants to send a payment link.',
  input_schema: {
    type: 'object',
    properties: {
      firstName: {
        type: 'string',
        description: "Customer's first name",
      },
      lastName: {
        type: 'string',
        description: "Customer's last name",
      },
      email: {
        type: 'string',
        description: "Customer's email address (if provided)",
      },
      items: {
        type: 'array',
        description: 'Line items on the invoice',
        items: {
          type: 'object',
          properties: {
            description: { type: 'string', description: 'Service or product description' },
            unitCost: { type: 'number', description: 'Cost per unit in dollars' },
            quantity: { type: 'integer', description: 'Number of units', default: 1 },
          },
          required: ['description', 'unitCost'],
        },
      },
      sendLink: {
        type: 'boolean',
        description: 'Whether the user wants to send the payment link (e.g. "send the payment link" or "email them")',
      },
    },
    required: ['firstName', 'lastName', 'items', 'sendLink'],
  },
};

export async function extractInvoiceDetails(prompt) {
  const response = await client.messages.create({
    model: 'claude-opus-4-5',
    max_tokens: 1024,
    tools: [extractInvoiceTool],
    tool_choice: { type: 'any' },
    messages: [
      {
        role: 'user',
        content: `Extract invoice details from the following request:\n\n${prompt}`,
      },
    ],
  });

  const toolUse = response.content.find((block) => block.type === 'tool_use');
  if (!toolUse) {
    throw new Error('Claude did not return structured invoice data. Please try rephrasing your request.');
  }

  const { firstName, lastName, email, items, sendLink } = toolUse.input;

  return {
    customer: { firstName, lastName, email: email ?? null },
    items: items.map((item) => ({
      description: item.description,
      unitCost: item.unitCost,
      quantity: item.quantity ?? 1,
    })),
    sendLink: sendLink ?? false,
  };
}
