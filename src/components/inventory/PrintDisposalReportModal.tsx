import React, { useRef, useEffect, useState } from 'react';
import { X, Printer, Download } from 'lucide-react';
import { DisposalSlip } from '../../types/inventory';
import { groupDisposalItems } from '../../utils/disposalHelpers';

interface PrintDisposalReportModalProps {
  isOpen: boolean;
  onClose: () => void;
  slip: DisposalSlip | null;
}

const formatDateParts = (dateStr?: string) => {
  const d = dateStr ? new Date(dateStr) : new Date();
  if (Number.isNaN(d.getTime())) {
    const now = new Date();
    return {
      day: String(now.getDate()).padStart(2, '0'),
      month: String(now.getMonth() + 1).padStart(2, '0'),
      year: String(now.getFullYear()),
    };
  }
  return {
    day: String(d.getDate()).padStart(2, '0'),
    month: String(d.getMonth() + 1).padStart(2, '0'),
    year: String(d.getFullYear()),
  };
};

export const PrintDisposalReportModal: React.FC<PrintDisposalReportModalProps> = ({
  isOpen,
  onClose,
  slip,
}) => {
  const printRef = useRef<HTMLDivElement>(null);
  const [logoBase64, setLogoBase64] = useState<string>('');

  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;
    fetch('/AHT.png')
      .then((res) => res.blob())
      .then((blob) => {
        const reader = new FileReader();
        reader.onloadend = () => {
          if (!cancelled && typeof reader.result === 'string') {
            setLogoBase64(reader.result);
          }
        };
        reader.readAsDataURL(blob);
      })
      .catch(() => {
        // Fallback to /AHT.png URL
      });
    return () => {
      cancelled = true;
    };
  }, [isOpen]);

  if (!isOpen || !slip) return null;

  const { day, month, year } = formatDateParts(slip.date);
  const grouped = groupDisposalItems(slip.items || []);
  const handoverPeople =
    slip.handoverPeople && slip.handoverPeople.length > 0
      ? slip.handoverPeople
      : [{ name: slip.createdBy || '', department: 'Đội Điện Nước' }];

  const logoSrc = logoBase64 || '/AHT.png';

  const handlePrint = () => {
    const printContent = printRef.current;
    if (!printContent) return;

    const printWindow = window.open('', '_blank');
    if (!printWindow) {
      alert('Vui lòng cho phép popup trình duyệt để in biên bản.');
      return;
    }

    printWindow.document.write(`
      <html>
        <head>
          <meta charset="utf-8" />
          <title>Bien_Ban_Vat_Tu_Hong_${slip.code}</title>
          <style>
            @page { size: A4 portrait; margin: 15mm 15mm 15mm 18mm; }
            @media print {
              body { -webkit-print-color-adjust: exact; print-color-adjust: exact; margin: 0; padding: 0; }
              table { page-break-inside: auto; }
              tr { page-break-inside: avoid; page-break-after: auto; }
              thead { display: table-header-group; }
              .signature-block { page-break-inside: avoid; }
            }
            body {
              font-family: 'Times New Roman', Times, serif;
              font-size: 12pt;
              line-height: 1.4;
              color: #000;
            }
            table.borderless, table.borderless td {
              border: none !important;
              padding: 2px 0;
            }
            table.data-table {
              width: 100%;
              border-collapse: collapse;
              margin-top: 8px;
              margin-bottom: 14px;
              font-size: 11.5pt;
            }
            table.data-table th, table.data-table td {
              border: 1px solid #000;
              padding: 5px 6px;
              vertical-align: middle;
            }
            table.data-table th {
              text-align: center;
              font-weight: bold;
              background-color: #f3f4f6;
            }
            .text-center { text-align: center; }
            .text-right { text-align: right; }
            .font-bold { font-weight: bold; }
            .italic { font-style: italic; }
            .uppercase { text-transform: uppercase; }
          </style>
        </head>
        <body onload="setTimeout(() => { window.print(); window.close(); }, 600)">
          ${printContent.innerHTML}
        </body>
      </html>
    `);
    printWindow.document.close();
  };

  const handleExportWord = () => {
    const printContent = printRef.current;
    if (!printContent) return;

    const safeFileName = (slip.code || 'BienBan').replace(/[^a-zA-Z0-9_-]/g, '_');
    const html = `
      <html xmlns:o='urn:schemas-microsoft-com:office:office' xmlns:w='urn:schemas-microsoft-com:office:word' xmlns='http://www.w3.org/TR/REC-html40'>
      <head>
        <meta charset="utf-8">
        <title>Biên bản bàn giao vật tư hỏng - ${slip.code}</title>
        <style>
          @page WordSection1 {
            size: 595.3pt 841.9pt;
            margin: 42.5pt 42.5pt 42.5pt 51pt;
          }
          div.WordSection1 { page: WordSection1; }
          body {
            font-family: 'Times New Roman', Times, serif;
            font-size: 12pt;
            line-height: 1.35;
            color: #000;
          }
          table.borderless { width: 100%; border-collapse: collapse; border: none; }
          table.borderless td { border: none; padding: 2px 0; vertical-align: top; }
          table.data-table { width: 100%; border-collapse: collapse; margin-top: 8pt; margin-bottom: 12pt; font-size: 11pt; }
          table.data-table th, table.data-table td { border: 1px solid #000; padding: 4pt 5pt; vertical-align: middle; }
          table.data-table th { text-align: center; font-weight: bold; background-color: #f3f4f6; }
          .text-center { text-align: center; }
          .text-right { text-align: right; }
          .font-bold { font-weight: bold; }
          .italic { font-style: italic; }
          .uppercase { text-transform: uppercase; }
        </style>
      </head>
      <body>
        <div class="WordSection1">
          ${printContent.innerHTML}
        </div>
      </body>
      </html>
    `;

    const blob = new Blob(['\ufeff', html], { type: 'application/msword' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `Bien_Ban_Ban_Giao_VT_Hong_${safeFileName}.doc`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 p-2 sm:p-4">
      <div className="bg-white rounded-xl shadow-2xl w-full max-w-5xl h-[94vh] flex flex-col overflow-hidden">
        {/* Toolbar */}
        <div className="flex flex-wrap justify-between items-center gap-2 px-4 sm:px-6 py-3.5 border-b bg-gray-50 shrink-0">
          <div>
            <h2 className="text-base sm:text-lg font-bold text-gray-900">
              Biên bản bàn giao vật tư hỏng ({slip.code})
            </h2>
            <p className="text-xs text-gray-500">
              Xem trước khổ A4 theo mẫu AHT — In trực tiếp hoặc tải file Word để ký xác nhận
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleExportWord}
              className="flex items-center gap-1.5 px-3.5 py-2 bg-emerald-600 text-white rounded-lg hover:bg-emerald-700 transition-colors shadow-xs text-sm font-medium"
            >
              <Download size={16} /> Tải Word (.doc)
            </button>
            <button
              type="button"
              onClick={handlePrint}
              className="flex items-center gap-1.5 px-3.5 py-2 bg-indigo-600 text-white rounded-lg hover:bg-indigo-700 transition-colors shadow-xs text-sm font-medium"
            >
              <Printer size={16} /> In / Lưu PDF
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-2 text-gray-500 hover:bg-gray-200 rounded-lg transition-colors"
            >
              <X size={20} />
            </button>
          </div>
        </div>

        {/* Printable A4 preview */}
        <div className="flex-1 overflow-auto p-3 sm:p-6 bg-gray-100">
          <div
            ref={printRef}
            className="bg-white shadow-md p-6 sm:p-[15mm] mx-auto w-full max-w-[210mm] min-h-[297mm] text-black"
            style={{ fontFamily: "'Times New Roman', Times, serif", fontSize: '12pt', lineHeight: 1.4 }}
          >
            {/* Top letterhead strip matching AHT paper */}
            <table
              className="borderless"
              style={{
                width: '100%',
                borderCollapse: 'collapse',
                borderBottom: '1px solid #d1d5db',
                marginBottom: '12px',
                paddingBottom: '6px',
              }}
            >
              <tbody>
                <tr>
                  <td style={{ width: '68%', verticalAlign: 'middle', paddingBottom: '6px' }}>
                    <div style={{ fontSize: '8.5pt', color: '#4b5563', fontWeight: 'bold' }}>
                      CTCP ĐẦU TƯ KHAI THÁC NHÀ GA QUỐC TẾ ĐÀ NẴNG
                    </div>
                    <div style={{ fontSize: '7.5pt', color: '#6b7280' }}>
                      DA NANG INTERNATIONAL TERMINAL INVESTMENT AND OPERATION JSC
                    </div>
                  </td>
                  <td style={{ width: '32%', textAlign: 'right', verticalAlign: 'middle', paddingBottom: '6px' }}>
                    <img
                      src={logoSrc}
                      alt="AHT"
                      style={{ height: '38px', width: 'auto', display: 'inline-block' }}
                    />
                  </td>
                </tr>
              </tbody>
            </table>

            {/* Company name + Số biên bản & Date */}
            <table className="borderless" style={{ width: '100%', borderCollapse: 'collapse', marginBottom: '14px' }}>
              <tbody>
                <tr>
                  <td style={{ width: '50%', textAlign: 'center', verticalAlign: 'top' }}>
                    <div style={{ fontWeight: 'bold', fontSize: '11pt', textTransform: 'uppercase' }}>
                      CÔNG TY CỔ PHẦN
                    </div>
                    <div style={{ fontWeight: 'bold', fontSize: '11pt', textTransform: 'uppercase' }}>
                      ĐẦU TƯ KHAI THÁC NHÀ GA
                    </div>
                    <div style={{ fontWeight: 'bold', fontSize: '11pt', textTransform: 'uppercase' }}>
                      QUỐC TẾ ĐÀ NẴNG
                    </div>
                    <div style={{ fontSize: '11pt', marginTop: '4px' }}>
                      Số: {slip.code}
                    </div>
                  </td>
                  <td style={{ width: '50%', textAlign: 'center', verticalAlign: 'top', fontStyle: 'italic', paddingTop: '14px' }}>
                    Đà Nẵng, ngày {day} tháng {month} năm {year}
                  </td>
                </tr>
              </tbody>
            </table>

            {/* Title */}
            <div
              style={{
                textAlign: 'center',
                fontWeight: 'bold',
                fontSize: '13.5pt',
                textTransform: 'uppercase',
                margin: '14px 0 8px 0',
              }}
            >
              BIÊN BẢN BÀN GIAO VẬT TƯ HỎNG
            </div>

            {/* Opening sentence */}
            <p style={{ margin: '0 0 8px 0', textIndent: '24px' }}>
              Hôm nay, ngày {day} tháng {month} năm {year}, tại Công ty Cổ phần Đầu tư Khai thác Nhà ga Quốc tế Đà Nẵng (AHT), chúng tôi gồm:
            </p>

            {/* 1. Bên bàn giao */}
            <div style={{ fontWeight: 'bold', marginTop: '6px' }}>1. Bên bàn giao:</div>
            <table className="borderless" style={{ width: '100%', borderCollapse: 'collapse', marginBottom: '6px' }}>
              <tbody>
                {handoverPeople.map((person, idx) => (
                  <tr key={idx}>
                    <td style={{ width: '52%', paddingLeft: '8px' }}>
                      - Tên: <strong>{person.name || '...........................................'}</strong>
                    </td>
                    <td style={{ width: '48%' }}>
                      ; &nbsp; Bộ phận: {person.department || 'Đội Điện Nước'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>

            {/* 2. Bên nhận bàn giao */}
            <div style={{ fontWeight: 'bold', marginTop: '6px' }}>2. Bên nhận bàn giao:</div>
            <table className="borderless" style={{ width: '100%', borderCollapse: 'collapse', marginBottom: '6px' }}>
              <tbody>
                <tr>
                  <td style={{ width: '52%', paddingLeft: '8px' }}>
                    - Tên: <strong>{slip.receiverName || '...........................................'}</strong>
                  </td>
                  <td style={{ width: '48%' }}>
                    ; &nbsp; Bộ phận: {slip.receiverDepartment || 'Tài Chính Kế Toán'}
                  </td>
                </tr>
              </tbody>
            </table>

            <p style={{ margin: '6px 0' }}>
              Lý do bàn giao: {slip.reason}
            </p>
            <p style={{ margin: '4px 0 8px 0' }}>
              Cùng bàn giao vật tư với nội dung như sau:
            </p>

            {/* Items Table */}
            <table
              className="data-table"
              style={{
                width: '100%',
                borderCollapse: 'collapse',
                marginTop: '6px',
                marginBottom: '14px',
                fontSize: '11pt',
              }}
            >
              <thead>
                <tr>
                  <th style={{ border: '1px solid #000', padding: '5px', width: '6%', textAlign: 'center', backgroundColor: '#f3f4f6' }}>
                    TT
                  </th>
                  <th style={{ border: '1px solid #000', padding: '5px', width: '32%', textAlign: 'center', backgroundColor: '#f3f4f6' }}>
                    Tên vật tư
                  </th>
                  <th style={{ border: '1px solid #000', padding: '5px', width: '21%', textAlign: 'center', backgroundColor: '#f3f4f6' }}>
                    Mã vật tư
                  </th>
                  <th style={{ border: '1px solid #000', padding: '5px', width: '8%', textAlign: 'center', backgroundColor: '#f3f4f6' }}>
                    ĐVT
                  </th>
                  <th style={{ border: '1px solid #000', padding: '5px', width: '7%', textAlign: 'center', backgroundColor: '#f3f4f6' }}>
                    SL
                  </th>
                  <th style={{ border: '1px solid #000', padding: '5px', width: '14%', textAlign: 'center', backgroundColor: '#f3f4f6' }}>
                    Tình trạng
                  </th>
                  <th style={{ border: '1px solid #000', padding: '5px', width: '12%', textAlign: 'center', backgroundColor: '#f3f4f6' }}>
                    Ghi chú
                  </th>
                </tr>
              </thead>
              <tbody>
                {grouped.map((group) => (
                  <React.Fragment key={group.groupName}>
                    <tr>
                      <td
                        style={{
                          border: '1px solid #000',
                          padding: '5px',
                          textAlign: 'center',
                          fontWeight: 'bold',
                          backgroundColor: '#fafafa',
                        }}
                      >
                        {group.roman}
                      </td>
                      <td
                        colSpan={6}
                        style={{
                          border: '1px solid #000',
                          padding: '5px',
                          textAlign: 'center',
                          fontWeight: 'bold',
                          backgroundColor: '#fafafa',
                        }}
                      >
                        {group.groupName}
                      </td>
                    </tr>
                    {group.items.map((item, idx) => (
                      <tr key={item.id || `${group.groupName}-${idx}`}>
                        <td style={{ border: '1px solid #000', padding: '5px', textAlign: 'center' }}>
                          {idx + 1}
                        </td>
                        <td style={{ border: '1px solid #000', padding: '5px' }}>
                          {item.itemName}
                        </td>
                        <td style={{ border: '1px solid #000', padding: '5px', textAlign: 'center' }}>
                          {item.itemCode || ''}
                        </td>
                        <td style={{ border: '1px solid #000', padding: '5px', textAlign: 'center' }}>
                          {item.unit || ''}
                        </td>
                        <td style={{ border: '1px solid #000', padding: '5px', textAlign: 'center' }}>
                          {item.quantity}
                        </td>
                        <td style={{ border: '1px solid #000', padding: '5px', textAlign: 'center' }}>
                          {item.condition || 'Hỏng, huỷ'}
                        </td>
                        <td style={{ border: '1px solid #000', padding: '5px' }}>
                          {item.notes || ''}
                        </td>
                      </tr>
                    ))}
                  </React.Fragment>
                ))}
              </tbody>
            </table>

            {/* Pledge */}
            <p style={{ margin: '12px 0 20px 0', textIndent: '24px' }}>
              Người bàn giao cam đoan rằng toàn bộ các vật tư nêu trên đã được bàn giao đầy đủ. Biên bản được lập thành 02 bản, mỗi bên giữ 01 bản, có giá trị như nhau./.
            </p>

            {/* Signatures */}
            <div className="signature-block" style={{ marginTop: '16px', pageBreakInside: 'avoid' }}>
              <table className="borderless" style={{ width: '100%', borderCollapse: 'collapse' }}>
                <tbody>
                  <tr>
                    <td style={{ width: '50%', textAlign: 'center', fontWeight: 'bold', paddingBottom: '85px' }}>
                      BÊN BÀN GIAO
                    </td>
                    <td style={{ width: '50%', textAlign: 'center', fontWeight: 'bold', paddingBottom: '85px' }}>
                      BÊN NHẬN BÀN GIAO
                    </td>
                  </tr>
                  <tr>
                    <td style={{ width: '50%', textAlign: 'center', fontWeight: 'bold' }}>
                      {handoverPeople.map((p) => p.name).filter(Boolean).join(' / ')}
                    </td>
                    <td style={{ width: '50%', textAlign: 'center', fontWeight: 'bold' }}>
                      {slip.receiverName}
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
