import React from 'react';
import { Download, Printer, X } from 'lucide-react';
import type { Invoice, Locale, UserBusinessProfile } from '../../types';
import { TRANSLATIONS } from '../../i18n';
import { downloadInvoicePdf, hasNonAsciiInvoiceText } from '../../services/invoicePdf';
import { getAccentTheme } from '../../services/theme';
import { InvoiceSheet } from '../invoices/InvoiceSheet';

interface InvoiceDetailModalProps {
  locale: Locale;
  invoice: Invoice;
  customerEmail?: string;
  businessProfile?: UserBusinessProfile | null;
  onClose: () => void;
  onRecordPayment: (invoice: Invoice) => void;
}

export const InvoiceDetailModal: React.FC<InvoiceDetailModalProps> = ({
  locale,
  invoice,
  customerEmail,
  businessProfile,
  onClose,
  onRecordPayment,
}) => {
  const t = TRANSLATIONS[locale];
  const theme = getAccentTheme(businessProfile?.brandAccent);
  // The built-in PDF engine has no Bangla font. Printing renders the sheet in
  // the browser, so "Save as PDF" from the print dialog keeps Bangla text.
  const isUnicodeInvoice = hasNonAsciiInvoiceText(invoice, businessProfile || null);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 overflow-y-auto">
      <div className="print-only-sheet bg-white border border-slate-200 rounded-xl w-full max-w-2xl shadow-xl overflow-hidden my-auto">
        <div className="no-print flex flex-wrap items-center justify-between gap-2 px-6 py-4 border-b border-slate-200">
          <h2 className="text-lg font-semibold text-slate-900">
            {invoice.invoiceNumber}
          </h2>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => downloadInvoicePdf(invoice, businessProfile || null)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 border border-slate-200 rounded-lg hover:bg-slate-50 whitespace-nowrap"
            >
              <Download size={14} /> {t.downloadPdf}
            </button>
            <button
              type="button"
              onClick={() => window.print()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 border border-slate-200 rounded-lg hover:bg-slate-50 whitespace-nowrap"
            >
              <Printer size={14} /> {t.print}
            </button>
            {!invoice.paid && (
              <button
                type="button"
                onClick={() => onRecordPayment(invoice)}
                className={`px-3 py-1.5 text-xs font-medium text-white rounded-lg whitespace-nowrap ${theme.primaryBg} ${theme.primaryHover}`}
              >
                {t.markPaid}
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label={t.close}
              className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg hover:bg-slate-100"
            >
              <X size={18} />
            </button>
          </div>
        </div>

        {isUnicodeInvoice && (
          <div className="no-print px-6 py-2.5 bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
            {t.printForUnicodePdf}
          </div>
        )}

        <InvoiceSheet
          locale={locale}
          invoice={invoice}
          customerEmail={customerEmail}
          businessProfile={businessProfile || null}
        />
      </div>
    </div>
  );
};
