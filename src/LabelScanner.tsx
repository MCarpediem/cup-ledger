import { useEffect, useId, useRef, useState, type ChangeEvent } from 'react';
import { Camera, ImagePlus, ScanLine, X } from 'lucide-react';
import { errorText } from './components';
import { metricInfo, type Basis } from './model';
import { labelNutrients, parseLabelNutrition, type LabelResult, type LabelValues } from './labelNutrition';
import { recognizeLabel, validateLabelImage } from './labelOcr';
import styles from './LabelScanner.module.css';

export function LabelScanner({ onApply }: { onApply: (values: LabelValues, basis: Basis, servingMl: number | null) => void }) {
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const camera = useRef<HTMLInputElement>(null);
  const album = useRef<HTMLInputElement>(null);
  const controller = useRef<AbortController | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState('');
  const [error, setError] = useState('');
  const [preview, setPreview] = useState('');
  const [image, setImage] = useState<File | null>(null);
  const [text, setText] = useState('');
  const [result, setResult] = useState<LabelResult | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview); }, [preview]);

  function reset() {
    controller.current?.abort(); controller.current = null;
    setOpen(false); setBusy(false); setImage(null); setPreview(''); setText(''); setResult(null); setError('');
    trigger.current?.focus();
  }
  async function scan(file: File) {
    controller.current?.abort();
    setError(''); setText(''); setResult(null);
    try { validateLabelImage(file); } catch (e) { setError(errorText(e)); return; }
    setImage(file); setPreview(URL.createObjectURL(file));
    const current = new AbortController(); controller.current = current;
    setBusy(true); setProgress('正在准备图片…');
    try {
      const raw = await recognizeLabel(file, current.signal, setProgress);
      if (current.signal.aborted) return;
      if (!raw.trim()) throw new Error('没有识别到文字，请靠近营养成分表，避开反光后重拍。');
      setText(raw); setResult(parseLabelNutrition(raw));
    } catch (e) {
      if (!current.signal.aborted) setError(`未能完成识别：${errorText(e)}`);
    } finally { if (!current.signal.aborted) setBusy(false); }
  }
  function choose(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]; event.target.value = '';
    if (file) void scan(file);
  }
  const valid = result && result.basis && (result.basis !== 'serving' || (result.servingMl !== null && result.servingMl > 0 && result.servingMl <= 10000))
    && labelNutrients.some(key => result.values[key] !== null)
    && labelNutrients.every(key => result.values[key] === null || (Number.isFinite(result.values[key]) && result.values[key]! >= 0));

  return <>
    <button ref={trigger} type="button" className={styles.trigger} aria-haspopup="dialog" aria-expanded={open} onClick={() => { setOpen(true); dialog.current?.showModal(); }}><ScanLine size={20} aria-hidden="true" />拍照识别营养标签</button>
    <dialog ref={dialog} className={styles.dialog} aria-labelledby={`${id}-title`} onClose={reset} onKeyDown={event => {
      // This dialog lives inside the drink form; Enter in a review field must
      // never implicitly submit and save the underlying drink.
      if (event.key === 'Enter' && event.target instanceof HTMLInputElement) event.preventDefault();
    }}>
      {open && <>
        <header className={styles.header}><div><h2 id={`${id}-title`}>识别营养标签</h2><p>对准营养成分表，拍清数字、单位和每份容量。</p></div><button type="button" className={styles.close} aria-label="关闭标签识别" onClick={() => dialog.current?.close()}><X size={22} /></button></header>
        <p className={styles.note}>照片仅在当前浏览器内识别，不会上传。首次使用需联网加载识别工具。</p>
        <div className={styles.actions}>
          <button type="button" disabled={busy} onClick={() => camera.current?.click()}><Camera size={20} aria-hidden="true" />拍照</button>
          <button type="button" disabled={busy} onClick={() => album.current?.click()}><ImagePlus size={20} aria-hidden="true" />从相册选择</button>
        </div>
        <input ref={camera} hidden type="file" accept="image/jpeg,image/png,image/webp,image/bmp" capture="environment" aria-label="拍摄营养标签" onChange={choose} />
        <input ref={album} hidden type="file" accept="image/jpeg,image/png,image/webp,image/bmp" aria-label="选择营养标签图片" onChange={choose} />
        {preview && <img className={styles.preview} src={preview} alt="待识别的饮品营养标签" />}
        {busy && <div role="status" className={styles.progress}>{progress}<button type="button" onClick={() => { controller.current?.abort(); setBusy(false); setProgress(''); }}>取消识别</button></div>}
        {error && <p role="alert" className={styles.error}>{error}</p>}
        {image && !busy && !result && <button type="button" className={styles.retry} onClick={() => void scan(image)}>重新识别这张图片</button>}
        {result && !busy && <div className={styles.review}>
          <h3>核对识别结果</h3>
          <p className={styles.note}>可修改下方数值。千焦已换算为千卡；碳水化合物不等于糖。确认后将替换四项营养值，未识别的项会留空，容量和酒精值保持原样。</p>
          {result.warnings.map(warning => <p key={warning} className={styles.warning}>{warning}</p>)}
          {!labelNutrients.some(key => result.values[key] !== null) && <p className={styles.warning}>未识别到可填写的成分，请重拍营养成分表，或对照原图输入数值。</p>}
          <label htmlFor={`${id}-basis`}>标签计量基准</label>
          <select id={`${id}-basis`} aria-label="标签计量基准" value={result.basis ?? ''} onChange={e => setResult({ ...result, basis: e.target.value ? e.target.value as Basis : null })}>
            <option value="">请选择并核对标签</option><option value="100ml">每 100 ml</option><option value="serving">每份（按标签容量）</option>
          </select>
          {result.basis === 'serving' && <label>标签每份容量（ml）<input aria-label="标签每份容量" type="number" min="1" max="10000" step="any" value={result.servingMl ?? ''} placeholder="填写标签的每份容量" onChange={e => setResult({ ...result, servingMl: e.target.value === '' ? null : Number(e.target.value) })} /></label>}
          <div className={styles.fields}>{labelNutrients.map(key => <label key={key}>{metricInfo[key].label}（{metricInfo[key].unit}）<input aria-label={`识别${metricInfo[key].label}`} type="number" min="0" step="any" placeholder="未识别，留空" value={result.values[key] ?? ''} onChange={e => setResult({ ...result, values: { ...result.values, [key]: e.target.value === '' ? null : Number(e.target.value) } })} /></label>)}</div>
          <details><summary>查看识别原文</summary><pre>{text}</pre></details>
          <button type="button" className={styles.apply} disabled={!valid} onClick={() => { if (result.basis && valid) { onApply(result.values, result.basis, result.servingMl); dialog.current?.close(); } }}>确认并填入营养成分</button>
        </div>}
        <button type="button" className={styles.dismiss} onClick={() => dialog.current?.close()}>取消并返回</button>
      </>}
    </dialog>
  </>;
}
