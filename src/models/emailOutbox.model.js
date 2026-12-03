const pool = require('../config/db');

async function enqueuePaymentPaid(client, paymentId, orderId) {
  await client.query(
    `INSERT INTO email_outbox (email_type, reference_id, recipient, payload)
     SELECT 'PAYMENT_PAID', $1, u.email, jsonb_build_object(
       'customerName', u.full_name, 'orderCode', CONCAT('ORD-', o.order_id),
       'orderDate', o.created_at, 'totalAmount', o.total_amount::text,
       'items', COALESCE((
         SELECT jsonb_agg(jsonb_build_object(
           'name', CASE WHEN rp.package_name IS NOT NULL AND mt.name IS NOT NULL
                   THEN CONCAT(rp.package_name, ' - ', mt.name)
                   ELSE COALESCE(mt.name, rp.package_name) END,
           'quantity', oi.quantity, 'unitPrice', oi.unit_price::text, 'subtotal', oi.total_price::text
         ) ORDER BY oi.order_item_id)
         FROM order_items oi
         LEFT JOIN rental_packages rp ON rp.package_id = oi.rental_package_id
         LEFT JOIN mushroom_types mt ON mt.mushroom_type_id = oi.mushroom_type_id
         WHERE oi.order_id = o.order_id
       ), '[]'::jsonb)
     )
     FROM orders o JOIN users u ON u.user_id = o.user_id
     WHERE o.order_id = $2 AND o.payment_status = 'PAID'
     ON CONFLICT (email_type, reference_id) DO NOTHING`,
    [paymentId, orderId],
  );
}

async function enqueueHarvestReady(client, sessionId) {
  await client.query(
    `INSERT INTO email_outbox (email_type, reference_id, recipient, payload)
     SELECT 'HARVEST_READY', s.session_id, u.email, jsonb_build_object('customerName', u.full_name)
     FROM cultivation_sessions s
     JOIN order_items oi ON oi.order_item_id = s.order_item_id
     JOIN orders o ON o.order_id = oi.order_id
     JOIN users u ON u.user_id = o.user_id
     WHERE s.session_id = $1
     ON CONFLICT (email_type, reference_id) DO NOTHING`,
    [sessionId],
  );
}

async function claim() {
  const result = await pool.query(
    `WITH due AS (
       SELECT email_type, reference_id FROM email_outbox
       WHERE status IN ('PENDING', 'FAILED') AND next_attempt_at <= CURRENT_TIMESTAMP
       ORDER BY next_attempt_at, email_type, reference_id
       LIMIT 1 FOR UPDATE SKIP LOCKED
     )
     UPDATE email_outbox e SET status = 'SENDING', attempts = attempts + 1,
       last_attempt_at = CURRENT_TIMESTAMP, next_attempt_at = NULL
     FROM due WHERE e.email_type = due.email_type AND e.reference_id = due.reference_id
     RETURNING e.email_type, e.reference_id, e.recipient, e.payload, e.attempts`,
  );
  return result.rows[0];
}

async function finish(email, status, error = null, retrySeconds = null) {
  await pool.query(
    `UPDATE email_outbox SET status = $4, last_error = $5,
       sent_at = CASE WHEN $4 = 'SENT' THEN CURRENT_TIMESTAMP END,
       next_attempt_at = CURRENT_TIMESTAMP + $6::integer * INTERVAL '1 second'
     WHERE email_type = $1 AND reference_id = $2 AND attempts = $3 AND status = 'SENDING'`,
    [email.email_type, email.reference_id, email.attempts, status, error, retrySeconds],
  );
}

module.exports = { enqueuePaymentPaid, enqueueHarvestReady, claim, finish };
