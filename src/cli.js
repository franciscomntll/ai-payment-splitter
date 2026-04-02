#!/usr/bin/env node
import 'dotenv/config';
import { program } from 'commander';
import { confirm } from '@inquirer/prompts';
import { extractInvoiceDetails } from './ai.js';
import { createInvoice, createPaymentLink, sendPaymentLink } from './payabli.js';

function validateEnv() {
  const required = ['ANTHROPIC_API_KEY', 'PAYABLI_API_KEY', 'PAYABLI_ENTRY'];
  const missing = required.filter((k) => !process.env[k]);
  if (missing.length > 0) {
    console.error(`\nMissing required environment variables:\n  ${missing.join('\n  ')}`);
    console.error('\nCopy .env.example to .env and fill in the values.');
    process.exit(1);
  }
}

function formatCurrency(amount) {
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(amount);
}

program
  .name('paycli')
  .description('AI-powered payment CLI – create invoices and send payment links with natural language')
  .version('1.0.0');

program
  .command('invoice <prompt>')
  .description('Create an invoice and optionally send a payment link from a natural-language request')
  .action(async (prompt) => {
    validateEnv();

    try {
      // Step 1: Extract structured data with Claude
      console.log('\nAnalyzing your request...');
      const { customer, items, sendLink } = await extractInvoiceDetails(prompt);

      const total = items.reduce((sum, item) => sum + item.unitCost * item.quantity, 0);

      // Step 2: Print extracted details and confirm
      console.log('\n--- Invoice Preview ---');
      console.log(`Customer : ${customer.firstName} ${customer.lastName}`);
      if (customer.email) console.log(`Email    : ${customer.email}`);
      console.log('Items:');
      for (const item of items) {
        console.log(`  • ${item.description} × ${item.quantity} @ ${formatCurrency(item.unitCost)}`);
      }
      console.log(`Total    : ${formatCurrency(total)}`);
      if (sendLink && customer.email) {
        console.log(`Action   : Create invoice + send payment link to ${customer.email}`);
      } else {
        console.log('Action   : Create invoice');
      }
      console.log('-----------------------\n');

      const proceed = await confirm({ message: 'Proceed?' });
      if (!proceed) {
        console.log('Cancelled.');
        process.exit(0);
      }

      // Step 3: Create the invoice
      console.log('\nCreating invoice...');
      const invoiceId = await createInvoice(customer, items);
      console.log(`Invoice created  : ID ${invoiceId}`);

      // Step 4: Create the payment link
      console.log('Generating payment link...');
      const linkId = await createPaymentLink(invoiceId);
      console.log(`Payment link ID  : ${linkId}`);

      // Step 5: Send the payment link if requested
      if (sendLink && customer.email) {
        console.log(`Sending payment link to ${customer.email}...`);
        await sendPaymentLink(linkId, customer.email);
        console.log('Payment link sent.');
      }

      console.log('\nDone!');
    } catch (err) {
      console.error(`\nError: ${err.message}`);
      process.exit(1);
    }
  });

program.parseAsync(process.argv);
