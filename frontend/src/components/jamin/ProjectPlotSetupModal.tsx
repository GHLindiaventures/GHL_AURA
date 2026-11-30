import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ZoomIn, ZoomOut, Crosshair, Trash2, Upload, CheckCircle2 } from 'lucide-react';
import { Modal } from '../common/Modal';
import { jaminApiService } from '../../services/jaminApiService';
import { parsePlotList, type ParsedPlotList } from '../../utils/plotListParser';
import { comparePlotNumbers } from '../../utils/plotUtils';
import { toast } from '../../context/ToastContext';

interface ProjectLike {
  id: number | string;
  name?: string;
  imageUrl?: string | null;
  layoutImageUrl?: string | null;
}

interface Props {
  isOpen: boolean;
  onClose: () => void;
  project: ProjectLike | null;
  /** Called after plots or positions were saved, so lists elsewhere can refresh. */
  onChanged?: () => void;
}

type Tab = 'plots' | 'layout';
interface Box { x: number; y: number; w: number; h: number }

const DEFAULT_SIZE = 0.03; // plot box width as a fraction of the image width

const SAMPLE = `Plot no\tArea sq.ft\tDimensions\tFacing\tPrice
1\t1200\t30 x 40\tEast\t1800000
2\t1500\t30 x 50\tNorth\t2250000`;

/**
 * Admin tool to set up a project's plot grid and where each plot sits on the layout drawing.
 *  1. Plot list: paste rows from Excel (or load a CSV) -> plots are created / updated.
 *  2. Layout positions: pick a plot, click it on the drawing; boxes can be dragged. Saved as fractions of the image.
 */
export const ProjectPlotSetupModal: React.FC<Props> = ({ isOpen, onClose, project, onChanged }) => {
  const [tab, setTab] = useState<Tab>('plots');

  // ── step 1: plot list ───────────────────────────────────────────────
  const [text, setText] = useState('');
  const [parsed, setParsed] = useState<ParsedPlotList>({ rows: [], warnings: [], columns: [] });
  const [updateExisting, setUpdateExisting] = useState(true);
  const [importing, setImporting] = useState(false);
  const [importMsg, setImportMsg] = useState<string | null>(null);
  const [importErr, setImportErr] = useState<string | null>(null);

  // ── step 2: layout positions ────────────────────────────────────────
  const [plots, setPlots] = useState<any[]>([]);
  const [boxes, setBoxes] = useState<Record<number, Box>>({});
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [boxSize, setBoxSize] = useState(DEFAULT_SIZE);
  const [zoom, setZoom] = useState(1);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const dragging = useRef<{ id: number; moved: boolean } | null>(null);
  const [imgAspect, setImgAspect] = useState(1); // width / height

  const imageUrl = ((project?.layoutImageUrl || project?.imageUrl) ?? '').trim();

  const loadPlots = useCallback(async () => {
    if (!project) return;
    const list = (await jaminApiService.getPlots(String(project.id))).filter((p: any) => String(p.projectId) === String(project.id));
    list.sort(comparePlotNumbers);
    setPlots(list);
    const next: Record<number, Box> = {};
    list.forEach((p: any) => {
      if (typeof p.layoutX === 'number' && typeof p.layoutY === 'number') {
        next[p.id] = { x: p.layoutX, y: p.layoutY, w: p.layoutW || DEFAULT_SIZE, h: p.layoutH || DEFAULT_SIZE };
      }
    });
    setBoxes(next);
    setDirty(false);
    setSelectedId(prev => prev ?? (list.find((p: any) => !next[p.id])?.id ?? null));
  }, [project]);

  useEffect(() => {
    if (!isOpen || !project) return;
    setTab('plots');
    setText(''); setParsed({ rows: [], warnings: [], columns: [] });
    setImportMsg(null); setImportErr(null); setZoom(1); setSelectedId(null);
    void loadPlots();
  }, [isOpen, project?.id]);

  useEffect(() => { setParsed(parsePlotList(text)); }, [text]);

  const sortedPlots = useMemo(() => plots, [plots]);
  const placedCount = Object.keys(boxes).length;
  const selectedPlot = sortedPlots.find(p => p.id === selectedId) ?? null;

  // ── step 1 actions ──────────────────────────────────────────────────
  const onFile = (file?: File | null) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => setText(String(reader.result || ''));
    reader.readAsText(file);
  };

  const doImport = async () => {
    if (!project || parsed.rows.length === 0) return;
    setImporting(true); setImportErr(null); setImportMsg(null);
    const res = await jaminApiService.bulkImportPlots(project.id, parsed.rows, updateExisting);
    setImporting(false);
    if (!res.success) { setImportErr(res.message || 'The plot list could not be imported.'); return; }
    setImportMsg(`${res.data?.created ?? 0} plot(s) created, ${res.data?.updated ?? 0} updated, ${res.data?.skipped ?? 0} skipped. The project now has ${res.data?.totalPlots ?? '?'} plots.`
      + (res.data?.messages?.length ? ` ${res.data.messages.join(' ')}` : ''));
    toast.success('Plot grid saved.');
    onChanged?.();
    await loadPlots();
  };

  // ── step 2 actions ──────────────────────────────────────────────────
  const fractionAt = (clientX: number, clientY: number) => {
    const r = imgRef.current?.getBoundingClientRect();
    if (!r || r.width === 0) return null;
    return {
      x: Math.min(1, Math.max(0, (clientX - r.left) / r.width)),
      y: Math.min(1, Math.max(0, (clientY - r.top) / r.height)),
    };
  };

  const nextUnplaced = (afterId: number | null, placed: Record<number, Box>) => {
    const i = sortedPlots.findIndex(p => p.id === afterId);
    const ordered = [...sortedPlots.slice(i + 1), ...sortedPlots.slice(0, Math.max(i, 0) + 1)];
    return ordered.find(p => !placed[p.id])?.id ?? null;
  };

  const sizeBox = (): { w: number; h: number } => ({ w: boxSize, h: boxSize * imgAspect });

  const placeAt = (e: React.MouseEvent) => {
    if (dragging.current?.moved) return;       // that click ended a drag
    if (selectedId == null) { toast.error('Select a plot in the list first.'); return; }
    const f = fractionAt(e.clientX, e.clientY);
    if (!f) return;
    const next = { ...boxes, [selectedId]: { x: f.x, y: f.y, ...sizeBox() } };
    setBoxes(next);
    setDirty(true);
    setSelectedId(nextUnplaced(selectedId, next) ?? selectedId);
  };

  const startDrag = (id: number) => (e: React.MouseEvent) => {
    e.stopPropagation();
    e.preventDefault();
    setSelectedId(id);
    dragging.current = { id, moved: false };
    const onMove = (ev: MouseEvent) => {
      const d = dragging.current;
      if (!d) return;
      const f = fractionAt(ev.clientX, ev.clientY);
      if (!f) return;
      d.moved = true;
      setBoxes(prev => ({ ...prev, [d.id]: { ...prev[d.id], x: f.x, y: f.y } }));
      setDirty(true);
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      // keep `moved` for the click event that follows, then reset
      window.setTimeout(() => { dragging.current = null; }, 0);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const applySizeToSelected = (size: number) => {
    setBoxSize(size);
    if (selectedId != null && boxes[selectedId]) {
      setBoxes(prev => ({ ...prev, [selectedId]: { ...prev[selectedId], w: size, h: size * imgAspect } }));
      setDirty(true);
    }
  };

  const clearSelected = () => {
    if (selectedId == null || !boxes[selectedId]) return;
    setBoxes(prev => { const n = { ...prev }; delete n[selectedId]; return n; });
    setDirty(true);
  };

  const savePositions = async () => {
    if (!project) return;
    setSaving(true);
    const positions = Object.entries(boxes).map(([id, b]) => ({
      plotId: Number(id), layoutX: b.x, layoutY: b.y, layoutW: b.w, layoutH: b.h,
    }));
    const res = await jaminApiService.saveLayoutPositions(project.id, positions, true);
    setSaving(false);
    if (!res.success) { toast.error(res.message || 'Could not save the positions.'); return; }
    toast.success(`${positions.length} plot position(s) saved.`);
    setDirty(false);
    onChanged?.();
  };

  const handleClose = () => {
    if (dirty && !confirm('You have unsaved plot positions. Close without saving?')) return;
    onClose();
  };

  // wheel zoom over the drawing
  const scrollRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || tab !== 'layout') return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey) return;             // plain wheel scrolls the drawing; Ctrl + wheel zooms
      e.preventDefault();
      setZoom(z => Math.min(5, Math.max(1, Math.round(z * (e.deltaY < 0 ? 1.15 : 1 / 1.15) * 100) / 100)));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [tab, isOpen, imageUrl]);

  const tabBtn = (t: Tab, label: string) => (
    <button
      type="button"
      className={`btn btn-sm ${tab === t ? 'btn-primary' : 'btn-secondary'}`}
      onClick={() => setTab(t)}
    >
      {label}
    </button>
  );

  return (
    <Modal
      isOpen={isOpen && !!project}
      onClose={handleClose}
      title={`Plots & layout — ${project?.name ?? ''}`}
      subtitle="Create the plot grid, then mark where each plot is on the layout drawing"
      maxWidth={1120}
      footer={
        tab === 'layout' ? (
          <>
            <span style={{ marginRight: 'auto', fontSize: 12.5, color: 'var(--text-secondary)' }}>
              {placedCount} of {plots.length} plots placed{dirty ? ' · unsaved changes' : ''}
            </span>
            <button type="button" className="btn btn-secondary" onClick={handleClose}>Close</button>
            <button type="button" className="btn btn-primary" onClick={savePositions} disabled={saving || !dirty}>
              {saving ? 'Saving…' : 'Save positions'}
            </button>
          </>
        ) : (
          <>
            <button type="button" className="btn btn-secondary" onClick={handleClose}>Close</button>
            <button type="button" className="btn btn-primary" onClick={doImport} disabled={importing || parsed.rows.length === 0}>
              {importing ? 'Saving…' : `Create / update ${parsed.rows.length} plot${parsed.rows.length === 1 ? '' : 's'}`}
            </button>
          </>
        )
      }
    >
      <div style={{ display: 'flex', gap: 8, marginBottom: 14 }}>
        {tabBtn('plots', '1. Plot list')}
        {tabBtn('layout', `2. Layout positions (${placedCount}/${plots.length})`)}
      </div>

      {tab === 'plots' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
            Paste the plot table from Excel (or load a CSV). Columns can be in any order if the first row has headings such as
            <strong> Plot no, Area sq.ft (or sq.m), Dimensions, Facing, Price (or Rate)</strong>. Without headings the order is
            Plot no, Area sq.ft, Dimensions, Facing, Price.
          </div>
          <textarea
            className="form-textarea"
            rows={8}
            value={text}
            onChange={e => setText(e.target.value)}
            placeholder={SAMPLE}
            style={{ fontFamily: 'monospace', fontSize: 12.5 }}
            aria-label="Plot list"
          />
          <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
            <label className="btn btn-secondary btn-sm" style={{ cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <Upload size={14} /> Load CSV file
              <input type="file" accept=".csv,.txt,.tsv,text/csv,text/plain" style={{ display: 'none' }} onChange={e => { onFile(e.target.files?.[0]); e.target.value = ''; }} />
            </label>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 13 }}>
              <input type="checkbox" checked={updateExisting} onChange={e => setUpdateExisting(e.target.checked)} />
              Update plots that already exist (matched by plot number). Booked / held plots keep their price and status.
            </label>
          </div>

          {parsed.rows.length > 0 && (
            <div>
              <div style={{ fontSize: 12.5, marginBottom: 6 }}>
                <strong>{parsed.rows.length} plot(s) found.</strong> Columns: {parsed.columns.join(', ')}.
              </div>
              <div style={{ maxHeight: 220, overflow: 'auto', border: '1px solid var(--border-base, #e2e8f0)', borderRadius: 8 }}>
                <table style={{ width: '100%', fontSize: 12.5, borderCollapse: 'collapse' }}>
                  <thead>
                    <tr style={{ textAlign: 'left', background: 'var(--bg-surface-hover, #f1f5f9)' }}>
                      {['Plot', 'Sq.ft', 'Sq.m', 'Dimensions', 'Facing', 'Price', 'Rate'].map(h => <th key={h} style={{ padding: '6px 10px' }}>{h}</th>)}
                    </tr>
                  </thead>
                  <tbody>
                    {parsed.rows.slice(0, 50).map(r => (
                      <tr key={r.plotNumber} style={{ borderTop: '1px solid var(--border-base, #e2e8f0)' }}>
                        <td style={{ padding: '5px 10px', fontWeight: 600 }}>{r.plotNumber}</td>
                        <td style={{ padding: '5px 10px' }}>{r.areaSqFt ?? '—'}</td>
                        <td style={{ padding: '5px 10px' }}>{r.areaSqM ?? '—'}</td>
                        <td style={{ padding: '5px 10px' }}>{r.dimensions ?? '—'}</td>
                        <td style={{ padding: '5px 10px' }}>{r.facing ?? '—'}</td>
                        <td style={{ padding: '5px 10px' }}>{r.price ? r.price.toLocaleString('en-IN') : '—'}</td>
                        <td style={{ padding: '5px 10px' }}>{r.pricePerSqft ?? '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {parsed.rows.length > 50 && <div style={{ padding: 8, fontSize: 12, color: 'var(--text-secondary)' }}>…and {parsed.rows.length - 50} more</div>}
              </div>
            </div>
          )}
          {parsed.warnings.length > 0 && (
            <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12.5, color: '#b45309' }}>
              {parsed.warnings.slice(0, 6).map(w => <li key={w}>{w}</li>)}
            </ul>
          )}
          {importErr && <div role="alert" style={{ color: '#b91c1c', fontSize: 13 }}>{importErr}</div>}
          {importMsg && (
            <div style={{ color: '#047857', fontSize: 13, display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              <CheckCircle2 size={16} /> {importMsg}
              <button type="button" className="btn btn-primary btn-sm" onClick={() => setTab('layout')}>Next: place plots on the layout →</button>
            </div>
          )}
        </div>
      )}

      {tab === 'layout' && (
        <div style={{ display: 'grid', gridTemplateColumns: '210px 1fr', gap: 14 }}>
          <div style={{ maxHeight: '62vh', overflow: 'auto', border: '1px solid var(--border-base, #e2e8f0)', borderRadius: 8 }}>
            {sortedPlots.length === 0 && <div style={{ padding: 12, fontSize: 13, color: 'var(--text-secondary)' }}>No plots yet. Create the plot list in step 1.</div>}
            {sortedPlots.map(p => {
              const placed = !!boxes[p.id];
              return (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => setSelectedId(p.id)}
                  style={{
                    display: 'flex', justifyContent: 'space-between', alignItems: 'center', width: '100%', textAlign: 'left',
                    padding: '7px 10px', border: 'none', borderBottom: '1px solid var(--border-base, #e2e8f0)', cursor: 'pointer',
                    background: p.id === selectedId ? 'rgba(220, 38, 38, 0.10)' : 'transparent', color: 'inherit', fontSize: 13,
                  }}
                >
                  <span style={{ fontWeight: p.id === selectedId ? 700 : 500 }}>Plot {p.plotNumber}</span>
                  <span style={{ fontSize: 11.5, color: placed ? '#047857' : 'var(--text-muted, #94a3b8)' }}>{placed ? '✓ placed' : 'not placed'}</span>
                </button>
              );
            })}
          </div>

          <div>
            {!imageUrl ? (
              <div style={{ padding: 24, color: 'var(--text-secondary)', fontSize: 13 }}>
                This project has no layout drawing yet. Upload it as the "Master Layout Blueprint / Site Plan" in Edit Project, then come back here.
              </div>
            ) : (
              <>
                <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', marginBottom: 8, fontSize: 12.5 }}>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                    <Crosshair size={14} />
                    {selectedPlot ? <>Click <strong>Plot {selectedPlot.plotNumber}</strong> on the drawing. Drag a box to move it.</> : 'Select a plot, then click it on the drawing.'}
                  </span>
                  <span style={{ marginLeft: 'auto', display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                    Box size
                    <input type="range" min={0.01} max={0.1} step={0.005} value={boxSize} onChange={e => applySizeToSelected(Number(e.target.value))} aria-label="Plot box size" />
                    <button type="button" className="btn btn-secondary btn-sm" onClick={() => setZoom(z => Math.max(1, +(z - 0.5).toFixed(2)))} disabled={zoom <= 1} title="Zoom out"><ZoomOut size={14} /></button>
                    <strong>{Math.round(zoom * 100)}%</strong>
                    <button type="button" className="btn btn-secondary btn-sm" onClick={() => setZoom(z => Math.min(5, +(z + 0.5).toFixed(2)))} disabled={zoom >= 5} title="Zoom in (or Ctrl + wheel)"><ZoomIn size={14} /></button>
                    <button type="button" className="btn btn-ghost btn-sm" onClick={clearSelected} disabled={selectedId == null || !boxes[selectedId]} title="Remove this plot's position"><Trash2 size={14} /></button>
                  </span>
                </div>
                <div
                  ref={scrollRef}
                  style={{ maxHeight: '58vh', overflow: 'auto', border: '1px solid var(--border-base, #e2e8f0)', borderRadius: 8, background: '#fff' }}
                >
                  <div ref={wrapRef} style={{ position: 'relative', width: `${zoom * 100}%`, cursor: 'crosshair', userSelect: 'none' }} onClick={placeAt}>
                    <img
                      ref={imgRef}
                      src={imageUrl}
                      alt="Layout drawing"
                      draggable={false}
                      onLoad={e => { const i = e.currentTarget; if (i.naturalHeight) setImgAspect(i.naturalWidth / i.naturalHeight); }}
                      style={{ width: '100%', display: 'block' }}
                    />
                    {sortedPlots.map(p => {
                      const b = boxes[p.id];
                      if (!b) return null;
                      const sel = p.id === selectedId;
                      return (
                        <div
                          key={p.id}
                          onMouseDown={startDrag(p.id)}
                          onClick={e => e.stopPropagation()}
                          title={`Plot ${p.plotNumber}`}
                          style={{
                            position: 'absolute', left: `${(b.x - b.w / 2) * 100}%`, top: `${(b.y - b.h / 2) * 100}%`,
                            width: `${b.w * 100}%`, height: `${b.h * 100}%`, boxSizing: 'border-box', cursor: 'move',
                            border: `2px solid ${sel ? '#dc2626' : '#2563eb'}`, background: sel ? 'rgba(220,38,38,0.22)' : 'rgba(37,99,235,0.14)',
                            display: 'flex', alignItems: 'center', justifyContent: 'center', overflow: 'hidden',
                            fontSize: Math.max(8, 11 * Math.min(zoom, 2)), fontWeight: 700, color: sel ? '#991b1b' : '#1e3a8a',
                          }}
                        >
                          {p.plotNumber}
                        </div>
                      );
                    })}
                  </div>
                </div>
                <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', marginTop: 6 }}>
                  After you place a plot the next unplaced plot is selected automatically, so click through the plots in order. Use zoom for small plots. Save when done.
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </Modal>
  );
};
