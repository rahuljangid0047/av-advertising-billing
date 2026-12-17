const express = require('express');
const { todayDate } = require('../../shared/db');
const { roundCurrency } = require('../../shared/pricingEngine');

function createDashboardRouter(db) {
  const router = express.Router();

  router.get('/', (req, res) => {
    const today = todayDate();
    const monthPrefix = today.slice(0, 7); // YYYY-MM

    const totalsRow = db.prepare(`
      SELECT
        COALESCE(SUM(CASE WHEN status != 'Voided' AND job_date = ? THEN total_amount ELSE 0 END), 0) AS today_billing,
        COUNT(*) FILTER (WHERE status != 'Voided' AND job_date = ?) AS today_jobs_count,
        COALESCE(SUM(CASE WHEN status != 'Voided' AND substr(job_date, 1, 7) = ? THEN total_amount ELSE 0 END), 0) AS monthly_billing,
        COUNT(*) FILTER (WHERE status != 'Voided' AND substr(job_date, 1, 7) = ?) AS monthly_jobs_count,
        COALESCE(SUM(CASE WHEN status != 'Voided' THEN total_amount ELSE 0 END), 0) AS total_billed,
        COALESCE(SUM(CASE WHEN status != 'Voided' THEN quantity ELSE 0 END), 0) AS total_production_quantity,
        COALESCE(SUM(CASE WHEN status != 'Voided' THEN area_sqft ELSE 0 END), 0) AS total_production_area_sqft,
        COUNT(*) FILTER (WHERE status = 'Rate Verification Required') AS verification_required_count,
        COUNT(*) FILTER (WHERE status != 'Voided') AS total_jobs_count
      FROM print_jobs
    `).get(today, today, monthPrefix, monthPrefix);

    const paidRow = db.prepare(`
      SELECT COALESCE(SUM(amount), 0) AS total_paid FROM payments
    `).get();

    const clientSalesRows = db.prepare(`
      SELECT
        c.id,
        c.name,
        c.phone,
        COUNT(pj.id) FILTER (WHERE pj.status != 'Voided') AS job_count,
        COALESCE(SUM(CASE WHEN pj.status != 'Voided' THEN pj.total_amount ELSE 0 END), 0) AS total_sales,
        COALESCE(SUM(CASE WHEN pj.status != 'Voided' THEN pj.quantity ELSE 0 END), 0) AS total_quantity,
        COALESCE(SUM(CASE WHEN pj.status != 'Voided' THEN pj.area_sqft ELSE 0 END), 0) AS total_area_sqft,
        COALESCE(p.total_paid, 0) AS total_paid
      FROM clients c
      LEFT JOIN print_jobs pj ON pj.client_id = c.id
      LEFT JOIN (
        SELECT client_id, SUM(amount) AS total_paid FROM payments GROUP BY client_id
      ) p ON p.client_id = c.id
      GROUP BY c.id
      ORDER BY total_sales DESC, c.name ASC
    `).all();

    const client_sales = clientSalesRows.map((r) => {
      const sales = roundCurrency(r.total_sales);
      const paid = roundCurrency(r.total_paid);
      return {
        ...r,
        total_sales: sales,
        total_paid: paid,
        remaining_balance: roundCurrency(sales - paid),
      };
    });

    const totalPendingPayments = roundCurrency(
      client_sales.reduce((acc, c) => acc + Math.max(0, c.remaining_balance), 0)
    );

    const event_sales = db.prepare(`
      SELECT
        ce.id,
        ce.name AS event_name,
        ce.client_id,
        c.name AS client_name,
        COUNT(pj.id) FILTER (WHERE pj.status != 'Voided') AS job_count,
        COALESCE(SUM(CASE WHEN pj.status != 'Voided' THEN pj.total_amount ELSE 0 END), 0) AS total_billing,
        COALESCE(SUM(CASE WHEN pj.status != 'Voided' THEN pj.quantity ELSE 0 END), 0) AS total_quantity,
        COALESCE(SUM(CASE WHEN pj.status != 'Voided' THEN pj.area_sqft ELSE 0 END), 0) AS total_area_sqft
      FROM client_events ce
      JOIN clients c ON c.id = ce.client_id
      LEFT JOIN print_jobs pj ON pj.event_id = ce.id
      GROUP BY ce.id
      ORDER BY total_billing DESC, ce.created_at DESC
    `).all().map((r) => ({
      ...r,
      total_billing: roundCurrency(r.total_billing),
      total_area_sqft: roundCurrency(r.total_area_sqft),
    }));

    const material_sales = db.prepare(`
      SELECT
        CASE WHEN TRIM(material) = '' THEN 'Unspecified' ELSE material END AS material,
        COUNT(*) AS job_count,
        COALESCE(SUM(quantity), 0) AS total_quantity,
        COALESCE(SUM(area_sqft), 0) AS total_area_sqft,
        COALESCE(SUM(total_amount), 0) AS total_sales
      FROM print_jobs
      WHERE status != 'Voided'
      GROUP BY LOWER(CASE WHEN TRIM(material) = '' THEN 'Unspecified' ELSE material END)
      ORDER BY total_sales DESC, total_quantity DESC
    `).all().map((r) => ({
      ...r,
      total_sales: roundCurrency(r.total_sales),
      total_area_sqft: roundCurrency(r.total_area_sqft),
    }));

    const invoiceStats = db.prepare(`
      SELECT
        COUNT(*) FILTER (WHERE status = 'Paid') AS paid_count,
        COALESCE(SUM(CASE WHEN status = 'Paid' THEN final_total ELSE 0 END), 0) AS paid_total,
        COUNT(*) FILTER (WHERE status IN ('Unpaid', 'Partial')) AS unpaid_count,
        COALESCE(SUM(CASE WHEN status IN ('Unpaid', 'Partial') THEN MAX(0, final_total - paid_amount) ELSE 0 END), 0) AS unpaid_balance,
        COUNT(*) AS total_invoices
      FROM invoices
    `).get();

    const pending_verification_jobs = db.prepare(`
      SELECT pj.*, c.name AS client_name, ce.name AS event_name
      FROM print_jobs pj
      JOIN clients c ON c.id = pj.client_id
      JOIN client_events ce ON ce.id = pj.event_id
      WHERE pj.status = 'Rate Verification Required'
      ORDER BY pj.detected_at DESC
      LIMIT 25
    `).all();

    const recent_jobs = db.prepare(`
      SELECT pj.*, c.name AS client_name, ce.name AS event_name
      FROM print_jobs pj
      JOIN clients c ON c.id = pj.client_id
      JOIN client_events ce ON ce.id = pj.event_id
      ORDER BY pj.detected_at DESC, pj.id DESC
      LIMIT 12
    `).all();

    res.json({
      kpis: {
        today_billing: roundCurrency(totalsRow.today_billing),
        today_jobs_count: totalsRow.today_jobs_count,
        monthly_billing: roundCurrency(totalsRow.monthly_billing),
        monthly_jobs_count: totalsRow.monthly_jobs_count,
        total_billed: roundCurrency(totalsRow.total_billed),
        total_paid: roundCurrency(paidRow.total_paid),
        total_pending_payments: totalPendingPayments,
        total_production_quantity: roundCurrency(totalsRow.total_production_quantity),
        total_production_area_sqft: roundCurrency(totalsRow.total_production_area_sqft),
        verification_required_count: totalsRow.verification_required_count,
        total_jobs_count: totalsRow.total_jobs_count,
        invoices_paid_count: invoiceStats.paid_count || 0,
        invoices_paid_total: roundCurrency(invoiceStats.paid_total || 0),
        invoices_unpaid_count: invoiceStats.unpaid_count || 0,
        invoices_unpaid_balance: roundCurrency(invoiceStats.unpaid_balance || 0),
        total_invoices: invoiceStats.total_invoices || 0,
      },
      client_sales,
      event_sales,
      material_sales,
      pending_verification_jobs,
      recent_jobs,
    });
  });

  return router;
}

module.exports = createDashboardRouter;
