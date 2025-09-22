import React, { useEffect, useState, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { supabase } from './supabaseClient';
import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';

export default function App() {
  const [readings, setReadings] = useState([]);
  const [reports, setReports] = useState([]);
  const [loading, setLoading] = useState(false);
  const [vehicleByReadingId, setVehicleByReadingId] = useState({});
  const [linking, setLinking] = useState({});
  const [modalOpen, setModalOpen] = useState(false);
  const [modalReadingId, setModalReadingId] = useState(null);
  const [form, setForm] = useState({ license_plate: '', vehicle_type: '', manufacture_year: '' });
  const [activeTab, setActiveTab] = useState('latest'); // latest | history | reports
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);

  function adcToValue(adc, sensor) {
    const fraction = Math.max(0, Math.min(1, adc / 4095));
    if (sensor === 'mq7') return fraction * 10.0;   // demo % vol CO
    return fraction * 3000; // demo ppm for MQ-2 / MQ-135
  }

  const defaultThresholds = { co_percent_limit: 3.5, hc_ppm_limit: 800 };

  const fetchData = useCallback(async () => {
    setLoading(true);
    try {
      const { data: rData, error: rErr } = await supabase
        .from('reading')
        .select('reading_id, raw_mq2, raw_mq7, raw_mq135, timestamp')
        .order('timestamp', { ascending: false })
        .limit(200);
      if (rErr) throw rErr;

      setReadings(rData || []);

      // fetch vehicles in bulk for the listed readings
      if ((rData || []).length > 0) {
        const ids = (rData || []).map(r => r.reading_id);
        const { data: vData } = await supabase.from('vehicle').select('*').in('reading_id', ids);
        const map = {};
        (vData || []).forEach(v => { map[v.reading_id] = v; });
        setVehicleByReadingId(map);
      } else {
        setVehicleByReadingId({});
      }

      const { data: repData } = await supabase
        .from('report')
        .select('*')
        .order('created_at', { ascending: false })
        .limit(50);
      setReports(repData || []);
    } catch (err) {
      console.error(err);
      alert('Error fetching data: ' + err.message);
    } finally {
      setLoading(false);
    }
  }, []);
  const latest = readings[0] || null;
  const history = readings.slice(1);

  function Gauge({ label, value, max, unit, colorFrom = '#22d3ee', colorTo = '#22c55e' }) {
    const pct = Math.max(0, Math.min(1, value / max));
    const radius = 70;
    const circumference = Math.PI * radius;
    const dash = pct * circumference;
    const gap = circumference - dash;
    return (
      <svg viewBox="0 0 200 120" className="w-44 h-44">
        <defs>
          <linearGradient id="gaugeGradient" x1="0%" y1="0%" x2="100%" y2="0%">
            <stop offset="0%" stopColor={colorFrom} />
            <stop offset="100%" stopColor={colorTo} />
          </linearGradient>
        </defs>
        <g transform="translate(100,100)">
          <path d={`M ${-radius} 0 A ${radius} ${radius} 0 0 1 ${radius} 0`} fill="none" stroke="#e2e8f0" strokeWidth="14" />
          <path d={`M ${-radius} 0 A ${radius} ${radius} 0 0 1 ${radius} 0`} fill="none" stroke="url(#gaugeGradient)" strokeWidth="14" strokeLinecap="round" strokeDasharray={`${dash} ${gap}`} />
        </g>
        <text x="100" y="45" textAnchor="middle" style={{ fontSize: 12, fill: '#64748b' }}>{label}</text>
        <text x="100" y="85" textAnchor="middle" style={{ fontSize: 20, fontWeight: 600, fill: '#0f172a' }}>{value.toFixed( value < 10 ? 3 : 2)}{unit}</text>
      </svg>
    );
  }

  useEffect(() => {
    fetchData();

    const channel = supabase
      .channel('public:reading')
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'reading' }, (payload) => {
        setReadings(prev => [payload.new, ...prev]);
      })
      .subscribe();

    return () => supabase.removeChannel(channel);
  }, [fetchData]);

  async function generateAndSaveReport(reading) {
    try {
      setLoading(true);

      const vehicle = vehicleByReadingId[reading.reading_id];

      const mq2_val = adcToValue(reading.raw_mq2, 'mq2');
      const mq7_val = adcToValue(reading.raw_mq7, 'mq7');
      const mq135_val = adcToValue(reading.raw_mq135, 'mq135');

      const co_percent = mq7_val;
      const hc_ppm = Math.max(mq2_val, mq135_val);

      const co_status = co_percent > defaultThresholds.co_percent_limit ? 'FAIL' : 'PASS';
      const hc_status = hc_ppm > defaultThresholds.hc_ppm_limit ? 'FAIL' : 'PASS';
      const air_quality_status = (co_status === 'PASS' && hc_status === 'PASS') ? 'GOOD' : 'POOR';

      const doc = new jsPDF({ unit: 'pt', format: 'a4' });

      // Header template
      doc.setFillColor(30, 64, 175); // blue-700
      doc.rect(0, 0, doc.internal.pageSize.getWidth(), 70, 'F');
      doc.setTextColor(255, 255, 255);
      doc.setFontSize(20);
      doc.text('Emissions Report', 40, 42);
      doc.setFontSize(10);
      doc.text(new Date().toLocaleString(), doc.internal.pageSize.getWidth() - 40, 42, { align: 'right' });
      doc.setTextColor(0, 0, 0);

      const vehicleRow = [
        ['Reading ID', String(reading.reading_id)],
        ['Timestamp', new Date(reading.timestamp).toLocaleString()],
        ['License plate', vehicle?.license_plate ?? 'N/A'],
        ['Vehicle type', vehicle?.vehicle_type ?? 'Unknown'],
        ['Manufacture year', vehicle?.manufacture_year ?? 'Unknown']
      ];

      let yStart = 90;
      autoTable(doc, { startY: yStart, head: [['Field', 'Value']], body: vehicleRow, theme: 'striped', styles: { fontSize: 10 } });
      yStart = doc.lastAutoTable.finalY + 12;
      autoTable(doc, {
        startY: yStart,
        head: [['Sensor', 'Raw ADC', 'Value']],
        body: [
          ['MQ-2', reading.raw_mq2, mq2_val.toFixed(2)],
          ['MQ-7', reading.raw_mq7, mq7_val.toFixed(3)],
          ['MQ-135', reading.raw_mq135, mq135_val.toFixed(2)]
        ],
        theme: 'grid',
        styles: { fontSize: 10 }
      });
      yStart = doc.lastAutoTable.finalY + 12;
      autoTable(doc, {
        startY: yStart,
        head: [['Metric', 'Value']],
        body: [
          ['CO (% vol)', co_percent.toFixed(3)],
          ['HC (ppm)', hc_ppm.toFixed(2)],
          ['CO Status', co_status],
          ['HC Status', hc_status],
          ['Air Quality', air_quality_status]
        ],
        theme: 'plain',
        styles: { fontSize: 11 },
        headStyles: { fillColor: [241, 245, 249], textColor: 0 }
      });

      // Trigger download for the user
      const filename = `report_${reading.reading_id}_${Date.now()}.pdf`;
      doc.save(filename);

      // Also upload to storage
      const pdfBlob = doc.output('blob');
      const file = new File([pdfBlob], filename, { type: 'application/pdf' });

      const { error: uploadErr } = await supabase.storage.from('reports').upload(filename, file, { upsert: true });
      if (uploadErr) throw uploadErr;

      const { data: publicData } = supabase.storage.from('reports').getPublicUrl(filename);
      const pdf_url = publicData?.publicUrl ?? null;

      const { error: insertErr } = await supabase.from('report').insert([{
        reading_id: reading.reading_id,
        mq2_ppm: mq2_val,
        mq7_ppm: mq7_val,
        mq135_ppm: mq135_val,
        co_status,
        hc_status,
        air_quality_status,
        pdf_url
      }]);

      if (insertErr) throw insertErr;

      alert('Report saved.');
      fetchData();
    } catch (err) {
      console.error(err);
      alert('Error: ' + err.message);
    } finally {
      setLoading(false);
    }
  }

  function openVehicleModal(readingId) {
    setModalReadingId(readingId);
    setForm({ license_plate: '', vehicle_type: '', manufacture_year: '' });
    setModalOpen(true);
  }

  async function submitVehicleForm(e) {
    e.preventDefault();
    if (!modalReadingId) return;
    const readingId = modalReadingId;
    const yearVal = form.manufacture_year && !Number.isNaN(Number(form.manufacture_year))
      ? Number(form.manufacture_year)
      : null;
    try {
      setLinking(prev => ({ ...prev, [readingId]: true }));
      const payload = { reading_id: readingId, license_plate: form.license_plate.trim() };
      if (form.vehicle_type.trim()) payload.vehicle_type = form.vehicle_type.trim();
      if (yearVal) payload.manufacture_year = yearVal;
      const { error } = await supabase.from('vehicle').insert([payload]);
      if (error) throw error;
      const { data } = await supabase.from('vehicle').select('*').eq('reading_id', readingId).maybeSingle();
      setVehicleByReadingId(prev => ({ ...prev, [readingId]: data }));
      setModalOpen(false);
    } catch (e) {
      console.error(e);
      alert('Failed to link vehicle: ' + e.message);
    } finally {
      setLinking(prev => ({ ...prev, [readingId]: false }));
    }
  }

  return (
    <div className="min-h-screen bg-slate-50 p-0 flex">
      <div className="min-h-screen bg-slate-50 flex flex-row">
  <aside className={`lg:flex lg:flex-col ${sidebarCollapsed ? 'lg:w-20' : 'lg:w-64'} lg:p-4 lg:border-r lg:border-slate-200 lg:bg-white transition-[width] duration-200 hidden lg:block`}>
    <div className="flex items-center justify-between mb-4">
      <div className="text-xl font-semibold">{sidebarCollapsed ? 'E' : 'Emission Report'}</div>
      

    </div>
    <nav className="space-y-1">
      <button className={`w-full text-left px-3 py-2 rounded hover:bg-slate-100 flex items-center gap-3 ${activeTab === 'latest' ? 'bg-slate-100' : ''}`} onClick={() => setActiveTab('latest')}>
        {!sidebarCollapsed && <span>Latest</span>}
      </button>
      <button className={`w-full text-left px-3 py-2 rounded hover:bg-slate-100 flex items-center gap-3 ${activeTab === 'history' ? 'bg-slate-100' : ''}`} onClick={() => setActiveTab('history')}>
        {!sidebarCollapsed && <span>History</span>}
      </button>
      <button className={`w-full text-left px-3 py-2 rounded hover:bg-slate-100 flex items-center gap-3 ${activeTab === 'reports' ? 'bg-slate-100' : ''}`} onClick={() => setActiveTab('reports')}>
        {!sidebarCollapsed && <span>Reports</span>}
      </button>
    </nav>
  </aside>
  {/* Rest of the content remains unchanged */}
  <div className="flex-1 min-w-0">
    {/* Main content, header, and other sections */}
  </div>
  {/* Mobile sidebar overlay */}
  {sidebarOpen && (
    <div className="fixed inset-0 z-40 lg:hidden flex">
      <div className="w-64 p-4 bg-white border-r border-slate-200 anim-slide-left">
        <div className="text-xl font-semibold mb-4">Emission Report</div>
        <nav className="space-y-1">
          <button className={`w-full text-left px-3 py-2 rounded hover:bg-slate-100 ${activeTab === 'latest' ? 'bg-slate-100' : ''}`} onClick={() => { setActiveTab('latest'); setSidebarOpen(false); }}>Latest</button>
          <button className={`w-full text-left px-3 py-2 rounded hover:bg-slate-100 ${activeTab === 'history' ? 'bg-slate-100' : ''}`} onClick={() => { setActiveTab('history'); setSidebarOpen(false); }}>History</button>
          <button className={`w-full text-left px-3 py-2 rounded hover:bg-slate-100 ${activeTab === 'reports' ? 'bg-slate-100' : ''}`} onClick={() => { setActiveTab('reports'); setSidebarOpen(false); }}>Reports</button>
        </nav>
      </div>
      <div className="flex-1 bg-black/30" onClick={() => setSidebarOpen(false)} />
    </div>
  )}
</div>
      <div className="flex-1 min-w-0">
        <div className="px-6 py-4 border-b border-slate-200 bg-white">
          <div className="max-w-5xl mx-auto flex items-center justify-between">
            <div className="flex items-center gap-3">
              <button className="lg:hidden px-3 py-2 rounded border border-slate-200 hover:bg-slate-100" onClick={() => setSidebarOpen(s => !s)} aria-label="Open menu">☰</button>
              <h1 className="text-2xl font-semibold">Emissions Dashboard</h1>
            </div>
            <div className="flex items-center gap-2">
              <button className="px-3 py-2 rounded text-white bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50" onClick={fetchData} disabled={loading}>Refresh</button>
            </div>
          </div>
        </div>
        <div className="max-w-5xl mx-auto p-6">

        {activeTab === 'latest' && (
          <section className="mb-6">
            <h2 className="text-xl font-medium mb-3">Latest Reading</h2>
            {latest ? (
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div className="bg-white border border-slate-200 rounded-xl p-4 flex items-center justify-center transition hover:shadow-sm">
                  <Gauge label="CO (% vol)" value={adcToValue(latest.raw_mq7, 'mq7')} max={10} unit="%" />
                </div>
                <div className="bg-white border border-slate-200 rounded-xl p-4 flex items-center justify-center transition hover:shadow-sm">
                  <Gauge label="HC (ppm)" value={Math.max(adcToValue(latest.raw_mq2, 'mq2'), adcToValue(latest.raw_mq135, 'mq135'))} max={3000} unit="" />
                </div>
                <div className="bg-white border border-slate-200 rounded-xl p-4 text-sm transition hover:shadow-sm">
                  <div className="mb-3"><span className="text-slate-500">Reading ID:</span> {latest.reading_id}</div>
                  <div className="mb-3"><span className="text-slate-500">Timestamp:</span> {new Date(latest.timestamp).toLocaleString()}</div>
                  <div className="mb-3">
                    {vehicleByReadingId[latest.reading_id]?.license_plate ? (
                      <span className="inline-flex items-center gap-2">
                        <span className="px-2 py-0.5 rounded-full bg-slate-100 border border-slate-200 text-xs">{vehicleByReadingId[latest.reading_id].license_plate}</span>
                        {vehicleByReadingId[latest.reading_id]?.vehicle_type && <span className="text-xs text-slate-500">{vehicleByReadingId[latest.reading_id].vehicle_type}</span>}
                        {vehicleByReadingId[latest.reading_id]?.manufacture_year && <span className="text-xs text-slate-500">{vehicleByReadingId[latest.reading_id].manufacture_year}</span>}
                      </span>
                    ) : (
                      <button className="px-3 py-2 rounded border border-slate-200 hover:bg-slate-50" onClick={() => openVehicleModal(latest.reading_id)}>
                        Link vehicle
                      </button>
                    )}
                  </div>
                  <div className="flex gap-2">
                    <button className="px-3 py-2 rounded text-white bg-emerald-600 hover:bg-emerald-700" onClick={() => generateAndSaveReport(latest)}>Generate Report</button>
                    <button className="px-3 py-2 rounded text-white bg-indigo-600 hover:bg-indigo-700" onClick={fetchData}>Refresh</button>
                  </div>
                </div>
              </div>
            ) : (
              <div className="bg-white border border-slate-200 rounded-xl p-6">No readings yet</div>
            )}
          </section>
        )}

        {activeTab === 'history' && (
          <section>
            <h2 className="text-xl font-medium mb-2">Reading History</h2>
            <div className="bg-white border border-slate-200 rounded-xl p-4 overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-xs text-slate-500">
                    <th className="p-2">ID</th>
                    <th className="p-2">Timestamp</th>
                    <th className="p-2">MQ-2</th>
                    <th className="p-2">MQ-7</th>
                    <th className="p-2">MQ-135</th>
                    <th className="p-2">Vehicle</th>
                    <th className="p-2">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {history.map(r => (
                    <tr key={r.reading_id} className="border-t hover:bg-slate-50">
                      <td className="p-2">{r.reading_id}</td>
                      <td className="p-2">{new Date(r.timestamp).toLocaleString()}</td>
                      <td className="p-2">{r.raw_mq2}</td>
                      <td className="p-2">{r.raw_mq7}</td>
                      <td className="p-2">{r.raw_mq135}</td>
                      <td className="p-2">
                        {vehicleByReadingId[r.reading_id]?.license_plate ? (
                          <span className="inline-flex items-center gap-2">
                            <span className="px-2 py-0.5 rounded-full bg-slate-100 border border-slate-200 text-xs">{vehicleByReadingId[r.reading_id].license_plate}</span>
                            {vehicleByReadingId[r.reading_id]?.vehicle_type && <span className="text-xs text-slate-500">{vehicleByReadingId[r.reading_id].vehicle_type}</span>}
                            {vehicleByReadingId[r.reading_id]?.manufacture_year && <span className="text-xs text-slate-500">{vehicleByReadingId[r.reading_id].manufacture_year}</span>}
                          </span>
                        ) : (
                          <button className="px-3 py-1.5 rounded border border-slate-200 hover:bg-slate-50" onClick={() => openVehicleModal(r.reading_id)}>
                            Link vehicle
                          </button>
                        )}
                      </td>
                      <td className="p-2">
                        <button className="px-3 py-1.5 rounded text-white bg-emerald-600 hover:bg-emerald-700" onClick={() => generateAndSaveReport(r)}>
                          Generate Report
                        </button>
                      </td>
                    </tr>
                  ))}
                  {history.length === 0 && <tr><td colSpan="7" className="p-4">No history</td></tr>}
                </tbody>
              </table>
            </div>
          </section>
        )}

        {activeTab === 'reports' && (
          <section>
            <h2 className="text-xl font-medium mb-2">Saved Reports</h2>
            <div className="bg-white border border-slate-200 rounded-xl p-4 overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-xs text-slate-500">
                    <th className="p-2">ID</th>
                    <th className="p-2">Reading ID</th>
                    <th className="p-2">Created</th>
                    <th className="p-2">Air Quality</th>
                    <th className="p-2">PDF</th>
                  </tr>
                </thead>
                <tbody>
                  {reports.map(rep => (
                    <tr key={rep.report_id} className="border-t hover:bg-slate-50">
                      <td className="px-6 py-4 whitespace-nowrap text-sm font-mono text-slate-700">{rep.report_id}</td>
                      <td className="px-6 py-4 whitespace-nowrap text-sm font-mono text-slate-700">{rep.reading_id}</td>
                      <td className="px-6 py-4 whitespace-nowrap text-sm text-slate-700">{new Date(rep.created_at).toLocaleString()}</td>
                      <td className="px-6 py-4 whitespace-nowrap text-sm">
                        <span className={`px-2 py-0.5 rounded-full text-xs border ${rep.air_quality_status === 'GOOD' ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : 'bg-rose-50 text-rose-700 border-rose-200'}`}>{rep.air_quality_status}</span>
                      </td>
                      <td className="px-6 py-4 whitespace-nowrap text-sm">
                        {rep.pdf_url ? (
                          <a href={rep.pdf_url} className="text-blue-600 underline" target="_blank" rel="noreferrer">Open</a>
                        ) : '—'}
                      </td>
                    </tr>
                  ))}
                  {reports.length === 0 && <tr><td colSpan="5" className="p-4">No reports yet</td></tr>}
                </tbody>
              </table>
            </div>
          </section>
        )}

{modalOpen && createPortal(
  <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/40 backdrop-blur-sm" role="dialog" aria-modal="true">
    <div className="w-full max-w-md rounded-xl shadow-2xl border border-slate-200 bg-white p-6">
      <form onSubmit={submitVehicleForm}>
        <div className="flex items-center justify-between mb-6">
          <h3 className="text-lg font-semibold text-slate-800">Link Vehicle</h3>
          <button
            type="button"
            className="p-2 rounded-full hover:bg-slate-100 text-slate-500"
            aria-label="Close"
            onClick={() => setModalOpen(false)}
          >
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>
        <div className="space-y-4">
          <div>
            <label className="block text-sm font-medium text-slate-600 mb-1">License Plate</label>
            <input
              className="w-full border border-slate-300 rounded-md px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
              value={form.license_plate}
              onChange={e => setForm(prev => ({ ...prev, license_plate: e.target.value }))}
              required
              placeholder="ABC-1234"
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-slate-600 mb-1">Vehicle Type (optional)</label>
            <input
              className="w-full border border-slate-300 rounded-md px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
              value={form.vehicle_type}
              onChange={e => setForm(prev => ({ ...prev, vehicle_type: e.target.value }))}
              placeholder="Petrol/Gasoline (4-stroke)"
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-slate-600 mb-1">Manufacture/Import Year (optional)</label>
            <input
              className="w-full border border-slate-300 rounded-md px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
              value={form.manufacture_year}
              onChange={e => setForm(prev => ({ ...prev, manufacture_year: e.target.value }))}
              placeholder="2015"
              inputMode="numeric"
            />
          </div>
        </div>
        <div className="mt-6 flex justify-end gap-3">
          <button
            type="button"
            className="px-4 py-2 rounded-md border border-slate-200 text-slate-600 hover:bg-slate-100 text-sm font-medium"
            onClick={() => setModalOpen(false)}
          >
            Cancel
          </button>
          <button
            type="submit"
            className="px-4 py-2 rounded-md bg-indigo-600 text-white hover:bg-indigo-700 text-sm font-medium"
            disabled={linking[modalReadingId]}
          >
            {linking[modalReadingId] ? 'Saving...' : 'Save'}
          </button>
        </div>
      </form>
    </div>
  </div>, document.body)
}
      </div>
      </div>
      
    </div>
  );
}