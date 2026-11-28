// One-off (Nov 2026): mark EVERY invoice still in 'draft' as 'paid'.
// Reason: all money for these invoices has already been received.
// Going forward, the scheduled Cloud Function `autoSettleDraftInvoices`
// does this automatically 5 days after invoice_date.
//
// Usage:
//   pnpm settle:drafts            dry-run (default): lists the drafts that WOULD be marked paid
//   pnpm settle:drafts --write    writes status=paid, paid_at, auto_settled + activity_log entries
//
// Credentials: firebase-admin + service account (GOOGLE_APPLICATION_CREDENTIALS
// or ./firebase-service-account.json, which is gitignored). Never the client SDK.

import { initializeApp, cert } from 'firebase-admin/app'
import { getFirestore, FieldValue } from 'firebase-admin/firestore'
import { readFileSync } from 'fs'
import { resolve } from 'path'

const PROJECT_ID = 'kakmell-resources'
const write = process.argv.includes('--write')

function getCredential() {
  const keyPath = process.env.GOOGLE_APPLICATION_CREDENTIALS ?? resolve(process.cwd(), 'firebase-service-account.json')
  try {
    const key = JSON.parse(readFileSync(keyPath, 'utf8'))
    console.log(`Using service account: ${key.client_email}`)
    return cert(key)
  } catch {
    console.error(`\n  Service account key not found at ${keyPath}\n`)
    process.exit(1)
  }
}

initializeApp({ credential: getCredential(), projectId: PROJECT_ID })
const db = getFirestore()

function fmt(ts: unknown): string {
  const d = ts && typeof (ts as { toDate?: unknown }).toDate === 'function'
    ? (ts as { toDate: () => Date }).toDate()
    : null
  return d ? d.toISOString().slice(0, 10) : '(no date)'
}

async function main() {
  const snap = await db.collection('invoices').where('status', '==', 'draft').get()

  console.log(`\ndraft invoices found: ${snap.size}`)
  let sum = 0
  for (const d of snap.docs) {
    const x = d.data()
    sum += Number(x.total ?? 0)
    console.log(`  ${String(x.invoice_no ?? d.id).padEnd(14)} ${fmt(x.invoice_date)}  RM${Number(x.total ?? 0).toFixed(2).padStart(10)}  ${x.billed_to ?? ''}`)
  }
  console.log(`  total value: RM${sum.toFixed(2)}`)

  if (!write) {
    console.log('\nDRY RUN — nothing written. Re-run with --write to mark all of the above as paid.')
    return
  }
  if (snap.empty) { console.log('\nNothing to write.'); return }

  // 2 writes per invoice (update + log) → chunk 200 invoices per batch (<500 ops)
  const docs = snap.docs
  for (let i = 0; i < docs.length; i += 200) {
    const batch = db.batch()
    for (const d of docs.slice(i, i + 200)) {
      const no = (d.data().invoice_no as string | undefined) ?? ''
      batch.update(d.ref, { status: 'paid', paid_at: FieldValue.serverTimestamp(), auto_settled: true })
      batch.set(db.collection('activity_log').doc(), {
        action: 'invoice_status_changed',
        category: 'invoice',
        description: `Status invois ${no} ditukar ke 'paid' (bulk settle — duit dah terima)`,
        entity_id: d.id,
        entity_name: no,
        performed_by: 'system',
        performed_by_name: 'Sistem (bulk settle)',
        timestamp: FieldValue.serverTimestamp(),
      })
    }
    await batch.commit()
  }
  console.log(`\nWRITTEN — ${docs.length} invoice(s) marked paid.`)
}

main().catch((e) => { console.error(e); process.exit(1) })
