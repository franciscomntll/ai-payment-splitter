import Anthropic from '@anthropic-ai/sdk';

const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

// ---------------------------------------------------------------------------
// split_bill – social-context-aware bill splitting
// ---------------------------------------------------------------------------

const splitBillTool = {
  name: 'split_bill',
  description:
    'Split a total bill amount among participants based on natural-language social context. ' +
    'Assign each person a fair share using any context clues (who skipped last time, who ordered more, equal split, etc.). ' +
    'The participant amounts MUST sum exactly to totalAmount.',
  input_schema: {
    type: 'object',
    properties: {
      totalAmount: {
        type: 'number',
        description: 'Total bill amount in dollars',
      },
      description: {
        type: 'string',
        description: 'What the bill is for (e.g. "dinner", "Uber ride")',
      },
      rationale: {
        type: 'string',
        description: 'One or two sentences explaining the overall split logic',
      },
      participants: {
        type: 'array',
        description: 'One entry per person',
        items: {
          type: 'object',
          properties: {
            firstName: { type: 'string', description: "Person's first name (use 'Person' if unknown)" },
            lastName: { type: 'string', description: "Person's last name or a number like '1', '2' if unknown" },
            email: { type: 'string', description: "Email address if mentioned in the prompt" },
            amount: { type: 'number', description: 'Dollar amount this person owes' },
            reason: { type: 'string', description: 'Short explanation for this person\'s share' },
          },
          required: ['firstName', 'amount', 'reason'],
        },
      },
    },
    required: ['totalAmount', 'description', 'rationale', 'participants'],
  },
};

export async function splitBill(prompt) {
  // Pre-extract the total so Claude never has to parse currency strings.
  // Try $X first, then fall back to "split <number>" (for when bash eats the $).
  const dollarMatch = prompt.match(/\$\s*([\d,]+(?:\.\d+)?)/);
  const splitMatch = prompt.match(/split\s+([\d,]+(?:\.\d+)?)/i);
  const extractedTotal = dollarMatch
    ? parseFloat(dollarMatch[1].replace(',', ''))
    : splitMatch
      ? parseFloat(splitMatch[1].replace(',', ''))
      : null;

  if (!dollarMatch && splitMatch) {
    console.log(`  [note] No "$" found in prompt (bash may have stripped it). Using detected amount: ${extractedTotal}`);
  }

  const augmentedPrompt = extractedTotal
    ? `${prompt}\n\n[TOTAL TO SPLIT: ${extractedTotal}. You MUST set totalAmount to exactly ${extractedTotal}. The participant amounts MUST sum to ${extractedTotal}.]`
    : prompt;

  const response = await client.messages.create({
    model: 'claude-opus-4-5',
    max_tokens: 1024,
    system:
      'You are a fair bill-splitting assistant. Your job is to assign CONCRETE dollar amounts to each person.\n' +
      'Rules:\n' +
      '1. The total amount to split is provided in [TOTAL TO SPLIT: X]. Use that exact number as totalAmount.\n' +
      '2. Assign a specific non-zero dollar amount to EVERY participant. Never leave an amount at 0.\n' +
      '3. All participant amounts MUST sum to exactly the totalAmount.\n' +
      '4. Apply social context to adjust shares (e.g. "didn\'t pay last time" → that person pays ~25% more than the equal share, redistribute the rest equally among others).\n' +
      '5. If names are not given, use "Person 1", "Person 2", etc.\n' +
      '6. Round amounts to 2 decimal places. Adjust one person\'s amount by a cent if needed to hit the exact total.',
    tools: [splitBillTool],
    tool_choice: { type: 'any' },
    messages: [{ role: 'user', content: augmentedPrompt }],
  });

  const toolUse = response.content.find((b) => b.type === 'tool_use');
  if (!toolUse) {
    throw new Error('Claude did not return a split. Please try rephrasing your request.');
  }

  console.log('\n┌─ Raw Claude response ───────────────────────────────────');
  console.log(JSON.stringify(toolUse.input, null, 2).split('\n').map((l) => `│  ${l}`).join('\n'));
  console.log('└─────────────────────────────────────────────────────────');

  const { totalAmount: claudeTotal, description, rationale, participants } = toolUse.input;

  // Trust the regex-extracted total over Claude's — Claude sometimes gets it wrong
  const totalAmount = extractedTotal ?? claudeTotal;

  if (!totalAmount || totalAmount <= 0) {
    throw new Error(`Could not determine the total amount. Make sure your prompt includes the dollar amount (e.g. "Split $120 between...").`);
  }

  // If Claude's individual amounts don't sum to the correct total, rescale them
  const claudeSum = participants.reduce((acc, p) => acc + p.amount, 0);
  if (claudeSum > 0 && Math.abs(claudeSum - totalAmount) > 0.02) {
    const scale = totalAmount / claudeSum;
    let running = 0;
    for (let i = 0; i < participants.length; i++) {
      if (i === participants.length - 1) {
        participants[i].amount = Math.round((totalAmount - running) * 100) / 100;
      } else {
        participants[i].amount = Math.round(participants[i].amount * scale * 100) / 100;
        running += participants[i].amount;
      }
    }
  }

  const zeros = participants.filter((p) => !p.amount || p.amount <= 0).map((p) => p.firstName);
  if (zeros.length > 0) {
    throw new Error(`Claude returned $0 for: ${zeros.join(', ')}. Try rephrasing or adding the total amount more explicitly.`);
  }

  // Sanity-check the sum (floating-point safe within $0.02)
  const sum = participants.reduce((acc, p) => acc + p.amount, 0);
  if (Math.abs(sum - totalAmount) > 0.02) {
    throw new Error(`Split amounts ($${sum.toFixed(2)}) do not add up to total ($${totalAmount}). Try again.`);
  }

  return {
    totalAmount,
    description,
    rationale,
    participants: participants.map((p) => ({
      firstName: p.firstName,
      lastName: p.lastName ?? null,
      email: p.email ?? null,
      amount: p.amount,
      reason: p.reason,
    })),
  };
}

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
