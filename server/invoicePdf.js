const PDFDocument = require('pdfkit');

function formatMoneyPdf(amount) {
  const num = Number(amount) || 0;
  return `Rs. ${num.toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function generateInvoicePdfBuffer({ invoice, items, client, event, settings }) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 45 });
    const chunks = [];

    doc.on('data', (chunk) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const pageWidth = doc.page.width - doc.page.margins.left - doc.page.margins.right;
    const leftX = doc.page.margins.left;
    const rightX = doc.page.width - doc.page.margins.right;

    // Header Banner
    doc.rect(leftX, 40, pageWidth, 74).fill('#0f172a');

    doc.fillColor('#ffffff').font('Helvetica-Bold').fontSize(20);
    doc.text(settings.business_name || 'AV Advertising', leftX + 18, 54, { width: 320 });

    doc.fillColor('#cbd5e1').font('Helvetica').fontSize(9);
    doc.text(
      settings.business_tagline || 'Large Format Printing, Signage & Display Solutions',
      leftX + 18,
      79,
      { width: 320 }
    );

    const contactParts = [
      settings.business_phone ? `Ph: ${settings.business_phone}` : '',
      settings.business_email || '',
      settings.business_gstin ? `GSTIN: ${settings.business_gstin}` : '',
    ].filter(Boolean);
    if (contactParts.length > 0) {
      doc.text(contactParts.join('  |  '), leftX + 18, 93, { width: 340 });
    }

    // Invoice Title & Meta on right inside banner
    doc.fillColor('#38bdf8').font('Helvetica-Bold').fontSize(16);
    doc.text('INVOICE', leftX, 52, { width: pageWidth - 18, align: 'right' });

    doc.fillColor('#f8fafc').font('Helvetica-Bold').fontSize(10);
    doc.text(`# ${invoice.invoice_number}`, leftX, 74, { width: pageWidth - 18, align: 'right' });

    doc.fillColor('#cbd5e1').font('Helvetica').fontSize(9);
    doc.text(`Date: ${invoice.invoice_date}`, leftX, 89, { width: pageWidth - 18, align: 'right' });

    // Status pill & Address strip
    let y = 128;
    if (settings.business_address) {
      doc.fillColor('#475569').font('Helvetica').fontSize(8.5);
      doc.text(`Office: ${settings.business_address}`, leftX, y, { width: 340 });
    }

    const statusColor =
      invoice.status === 'Paid'
        ? '#15803d'
        : invoice.status === 'Partial'
          ? '#b45309'
          : '#b91c1c';
    doc.fillColor(statusColor).font('Helvetica-Bold').fontSize(10);
    doc.text(`STATUS: ${invoice.status.toUpperCase()}`, leftX, y, {
      width: pageWidth,
      align: 'right',
    });

    y += 22;
    doc.moveTo(leftX, y).lineTo(rightX, y).strokeColor('#e2e8f0').lineWidth(1).stroke();
    y += 14;

    // Client & Event Details box
    const boxHeight = 76;
    doc.roundedRect(leftX, y, pageWidth, boxHeight, 4).fillAndStroke('#f8fafc', '#e2e8f0');

    doc.fillColor('#64748b').font('Helvetica-Bold').fontSize(8);
    doc.text('BILL TO (CLIENT)', leftX + 14, y + 10);
    doc.text('EVENT / CAMPAIGN', leftX + 290, y + 10);

    doc.fillColor('#0f172a').font('Helvetica-Bold').fontSize(12);
    doc.text(client.name, leftX + 14, y + 23, { width: 255 });

    doc.fillColor('#334155').font('Helvetica').fontSize(8.5);
    const clientMeta = [
      client.phone ? `Phone: ${client.phone}` : '',
      client.email ? `Email: ${client.email}` : '',
      client.address ? `Address: ${client.address}` : '',
      client.gstin ? `GSTIN: ${client.gstin}` : '',
    ].filter(Boolean);
    doc.text(clientMeta.join('\n') || 'Client Account Ledger', leftX + 14, y + 40, {
      width: 260,
      height: 32,
    });

    doc.fillColor('#0f172a').font('Helvetica-Bold').fontSize(11);
    doc.text(event ? event.name : 'All Events (Consolidated)', leftX + 290, y + 24, {
      width: pageWidth - 304,
    });

    doc.fillColor('#475569').font('Helvetica').fontSize(8.5);
    doc.text(`Total Line Items: ${items.length}`, leftX + 290, y + 42);
    doc.text(`Currency: INR (Rs.)`, leftX + 290, y + 55);

    y += boxHeight + 18;

    // Table Header
    const colX = {
      idx: leftX + 6,
      desc: leftX + 28,
      mat: leftX + 205,
      size: leftX + 275,
      qty: leftX + 322,
      rate: leftX + 362,
      amt: leftX + 432,
    };

    const drawTableHeader = (topY) => {
      doc.rect(leftX, topY, pageWidth, 24).fill('#1e293b');
      doc.fillColor('#ffffff').font('Helvetica-Bold').fontSize(8.5);
      doc.text('#', colX.idx, topY + 7, { width: 18 });
      doc.text('Job / Event', colX.desc, topY + 7, { width: 170 });
      doc.text('Material', colX.mat, topY + 7, { width: 65 });
      doc.text('Size', colX.size, topY + 7, { width: 44 });
      doc.text('Qty', colX.qty, topY + 7, { width: 35, align: 'right' });
      doc.text('Rate', colX.rate, topY + 7, { width: 66, align: 'right' });
      doc.text('Amount', colX.amt, topY + 7, { width: rightX - colX.amt - 8, align: 'right' });
      return topY + 24;
    };

    y = drawTableHeader(y);

    items.forEach((item, index) => {
      const rowHeight = 28;
      if (y + rowHeight > doc.page.height - 170) {
        doc.addPage();
        y = 45;
        y = drawTableHeader(y);
      }

      if (index % 2 === 1) {
        doc.rect(leftX, y, pageWidth, rowHeight).fill('#f8fafc');
      }

      doc.fillColor('#0f172a').font('Helvetica').fontSize(8.5);
      doc.text(String(index + 1), colX.idx, y + 6, { width: 18 });

      doc.font('Helvetica-Bold').fontSize(8.5);
      doc.text(item.description, colX.desc, y + 5, { width: 172, ellipsis: true, lineBreak: false });
      doc.fillColor('#64748b').font('Helvetica').fontSize(7.5);
      doc.text(item.event_name || '', colX.desc, y + 16, { width: 172, ellipsis: true, lineBreak: false });

      doc.fillColor('#0f172a').font('Helvetica').fontSize(8.5);
      doc.text(item.material || '-', colX.mat, y + 8, { width: 66, ellipsis: true, lineBreak: false });
      doc.text(item.size_label || '-', colX.size, y + 8, { width: 44 });
      doc.text(String(item.quantity || 0), colX.qty, y + 8, { width: 35, align: 'right' });

      const shortMethod =
        item.pricing_method === 'Per Square Foot'
          ? '/sqft'
          : item.pricing_method === 'Per Piece'
            ? '/pc'
            : item.pricing_method === 'Per Sheet'
              ? '/sht'
              : '';
      doc.text(`${formatMoneyPdf(item.rate)}${shortMethod}`, colX.rate - 10, y + 8, {
        width: 76,
        align: 'right',
      });

      doc.font('Helvetica-Bold').fontSize(8.5);
      doc.text(formatMoneyPdf(item.amount), colX.amt, y + 8, {
        width: rightX - colX.amt - 8,
        align: 'right',
      });

      y += rowHeight;
      doc.moveTo(leftX, y).lineTo(rightX, y).strokeColor('#e2e8f0').lineWidth(0.5).stroke();
    });

    y += 18;
    if (y + 145 > doc.page.height - 45) {
      doc.addPage();
      y = 45;
    }

    // Totals block
    const summaryWidth = 235;
    const summaryX = rightX - summaryWidth;
    const balance = Math.max(0, Number(invoice.final_total) - Number(invoice.paid_amount));

    doc.roundedRect(summaryX, y, summaryWidth, 118, 4).fillAndStroke('#f8fafc', '#cbd5e1');

    const drawTotalRow = (label, value, rowY, bold = false, color = '#0f172a') => {
      doc.fillColor('#475569').font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(9.5);
      doc.text(label, summaryX + 12, rowY, { width: 110 });
      doc.fillColor(color).font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(9.5);
      doc.text(value, summaryX + 115, rowY, { width: summaryWidth - 127, align: 'right' });
    };

    drawTotalRow('Subtotal', formatMoneyPdf(invoice.subtotal), y + 10);
    drawTotalRow('Discount', `- ${formatMoneyPdf(invoice.discount_amount)}`, y + 28, false, '#64748b');

    doc.moveTo(summaryX + 10, y + 46).lineTo(rightX - 10, y + 46).strokeColor('#cbd5e1').lineWidth(0.8).stroke();
    drawTotalRow('Final Total', formatMoneyPdf(invoice.final_total), y + 52, true, '#0f172a');
    drawTotalRow('Paid Amount', formatMoneyPdf(invoice.paid_amount), y + 72, false, '#15803d');
    drawTotalRow('Remaining Balance', formatMoneyPdf(balance), y + 92, true, balance > 0 ? '#b91c1c' : '#15803d');

    // Notes on left of totals
    if (invoice.notes) {
      doc.fillColor('#475569').font('Helvetica-Bold').fontSize(8.5);
      doc.text('Notes / Terms:', leftX, y + 4);
      doc.fillColor('#64748b').font('Helvetica').fontSize(8.5);
      doc.text(invoice.notes, leftX, y + 18, { width: pageWidth - summaryWidth - 20 });
    }

    // Footer
    const footerY = doc.page.height - 55;
    doc.moveTo(leftX, footerY - 8).lineTo(rightX, footerY - 8).strokeColor('#e2e8f0').lineWidth(0.5).stroke();
    doc.fillColor('#64748b').font('Helvetica').fontSize(8);
    doc.text(
      `Generated by ${settings.business_name || 'AV Advertising'} Automatic Pricing & Billing Engine`,
      leftX,
      footerY,
      { width: pageWidth, align: 'center' }
    );

    doc.end();
  });
}

module.exports = {
  generateInvoicePdfBuffer,
};
