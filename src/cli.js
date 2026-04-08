#!/usr/bin/env node
import "dotenv/config";
import { program } from "commander";
import { createInterface } from "node:readline";
import { extractInvoiceDetails, splitBill } from "./ai.js";
import {
  createInvoice,
  createPaymentLink,
  sendPaymentLink,
  searchCustomer,
} from "./payabli.js";

function validateEnv() {
  const required = ["ANTHROPIC_API_KEY", "PAYABLI_API_KEY", "PAYABLI_ENTRY"];
  const missing = required.filter((k) => !process.env[k]);
  if (missing.length > 0) {
    console.error(
      `\nMissing required environment variables:\n  ${missing.join("\n  ")}`,
    );
    console.error("\nCopy .env.example to .env and fill in the values.");
    process.exit(1);
  }
}

function askConfirm(question) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => {
    rl.question(`${question} (y/N) `, (answer) => {
      rl.close();
      resolve(answer.trim().toLowerCase() === "y");
    });
  });
}

function formatCurrency(amount) {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
  }).format(amount);
}

program
  .name("paycli")
  .description(
    "AI-powered payment CLI – create invoices and send payment links with natural language",
  )
  .version("1.0.0");

program
  .command("invoice <prompt>")
  .description(
    "Create an invoice and optionally send a payment link from a natural-language request",
  )
  .action(async (prompt) => {
    validateEnv();

    try {
      // Step 1: Extract structured data with Claude
      console.log("\nAnalyzing your request...");
      const { customer, items, sendLink } = await extractInvoiceDetails(prompt);

      const total = items.reduce(
        (sum, item) => sum + item.unitCost * item.quantity,
        0,
      );

      // Step 2: If no email was extracted, look up the customer in Payabli
      if (!customer.email) {
        console.log(
          `Looking up customer "${customer.firstName} ${customer.lastName}" in Payabli...`,
        );
        const record = await searchCustomer(
          customer.firstName,
          customer.lastName,
        );
        if (record?.email) {
          customer.email = record.email;
          console.log(`Found customer record: ${customer.email}`);
        } else {
          console.log("No customer record found — proceeding without email.");
        }
      }

      // Step 3: Print extracted details and confirm
      console.log("\n--- Invoice Preview ---");
      console.log(`Customer : ${customer.firstName} ${customer.lastName}`);
      if (customer.email) console.log(`Email    : ${customer.email}`);
      console.log("Items:");
      for (const item of items) {
        console.log(
          `  • ${item.description} × ${item.quantity} @ ${formatCurrency(item.unitCost)}`,
        );
      }
      console.log(`Total    : ${formatCurrency(total)}`);
      if (sendLink && customer.email) {
        console.log(
          `Action   : Create invoice + send payment link to ${customer.email}`,
        );
      } else {
        console.log("Action   : Create invoice");
      }
      console.log("-----------------------\n");

      const proceed = await askConfirm("Proceed?");
      if (!proceed) {
        console.log("Cancelled.");
        process.exit(0);
      }

      // Step 4: Create the invoice
      console.log("\nCreating invoice...");
      const invoiceNumber = `INV-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
      const invoiceId = await createInvoice(customer, items, invoiceNumber);
      console.log(`Invoice created  : ID ${invoiceId}`);

      // Step 5: Create the payment link (and send via mail2 if email present)
      console.log("Generating payment link...");
      const emailToSend = sendLink && customer.email ? customer.email : null;
      const linkId = await createPaymentLink(invoiceId, emailToSend);
      console.log(`Payment link ID  : ${linkId}`);
      if (emailToSend) {
        console.log(`Payment link sent to ${emailToSend}`);
      }

      console.log("\nDone!");
    } catch (err) {
      console.error(`\nError: ${err.message}`);
      process.exit(1);
    }
  });

program
  .command("split <prompt>")
  .description(
    "Split a bill among multiple people using natural-language social context",
  )
  .action(async (prompt) => {
    validateEnv();

    try {
      // Step 1: Claude determines the fair split
      console.log("\nAnalyzing split...");
      const { totalAmount, description, rationale, participants } =
        await splitBill(prompt);

      // Show Claude's full analysis before doing anything else
      console.log(
        "\n┌─ Claude's analysis ─────────────────────────────────────",
      );
      console.log(`│  ${rationale}`);
      for (const p of participants) {
        const name = `${p.firstName} ${p.lastName ?? ""}`.trim();
        console.log(`│  • ${name}: ${formatCurrency(p.amount)} — ${p.reason}`);
      }
      console.log(
        "└─────────────────────────────────────────────────────────\n",
      );

      // Step 2: Resolve emails and customerId from Payabli
      console.log("Looking up customer records in Payabli...");
      for (const p of participants) {
        const record = await searchCustomer(p.firstName, p.lastName ?? "");
        if (record) {
          if (!p.email && record.email) p.email = record.email;
          p.customerId = record.customerId;
          console.log(
            `  ✓ ${p.firstName} ${p.lastName ?? ""} → ${p.email ?? "(no email)"} [id: ${p.customerId}]`,
          );
        } else {
          console.log(
            `  – ${p.firstName} ${p.lastName ?? ""} → no record found`,
          );
        }
        if (p.email && !record) {
          console.log(
            `  ✓ ${p.firstName} ${p.lastName ?? ""} → ${p.email} (from prompt)`,
          );
        }
      }

      // Step 3: Print preview table
      const nameWidth = Math.max(
        ...participants.map(
          (p) => `${p.firstName} ${p.lastName ?? ""}`.trim().length,
        ),
        8,
      );
      console.log(
        `\n--- Split Preview: ${description} (${formatCurrency(totalAmount)} total) ---`,
      );
      for (const p of participants) {
        const name = `${p.firstName} ${p.lastName ?? ""}`
          .trim()
          .padEnd(nameWidth);
        const amount = formatCurrency(p.amount).padStart(8);
        const email = p.email ? ` → ${p.email}` : " → (no email)";
        console.log(`  ${name}  ${amount}${email}`);
      }
      console.log("-".repeat(60) + "\n");

      const proceed = await askConfirm(
        "Create invoices and send payment links?",
      );
      if (!proceed) {
        console.log("Cancelled.");
        process.exit(0);
      }

      // Step 4: Create invoice + payment link for each participant
      console.log("");
      const results = [];
      for (const p of participants) {
        const label = `${p.firstName} ${p.lastName ?? ""}`.trim();
        process.stdout.write(`  ${label.padEnd(nameWidth)}  `);

        let invoiceId;
        let linkId;
        let sent = false;

        try {
          const invoiceNumber = `INV-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

          invoiceId = await createInvoice(
            {
              firstName: p.firstName,
              lastName: p.lastName ?? "",
              email: p.email,
              customerId: p.customerId,
            },
            [{ description, unitCost: p.amount, quantity: 1 }],
            invoiceNumber,
          );
          console.log(`invoice #${invoiceId}`);
        } catch (err) {
          console.log(`INVOICE FAILED: ${err.message}`);
          results.push({ label, amount: p.amount, invoiceId: null, error: err.message });
          continue;
        }

        try {
          linkId = await createPaymentLink(invoiceId, p.email);
          sent = !!p.email;
          console.log(
            `    link ${linkId}  ${sent ? `✓ sent to ${p.email}` : "(no email – link created)"}`,
          );
        } catch (err) {
          console.log(`    PAYMENT LINK FAILED: ${err.message}`);
        }

        results.push({ label, amount: p.amount, invoiceId, linkId: linkId ?? null, email: p.email, sent });
      }

      // Step 5: Summary
      console.log("\n--- Done ---");
      for (const r of results) {
        const inv = r.invoiceId ? `invoice #${r.invoiceId}` : 'no invoice';
        const link = r.linkId ? `link ${r.linkId}` : r.error ? 'link failed' : '';
        console.log(
          `  ${r.label.padEnd(nameWidth)}  ${formatCurrency(r.amount).padStart(8)}  ${inv}  ${link}`,
        );
      }
      console.log("");
    } catch (err) {
      console.error(`\nError: ${err.message}`);
      process.exit(1);
    }
  });

program.parseAsync(process.argv);
