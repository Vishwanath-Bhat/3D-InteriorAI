  import { lazy, Suspense, useCallback, useMemo, useState } from 'react'
  import { APP_NAME, APP_TAGLINE } from '../../config/brand'
  import {
    artifactUrl,
    postReconstruct,
    type ReconstructArtifacts,
    type ReconstructFailure,
    type ReconstructSuccess,
  } from './services/reconstructionApi'
  const ObjMtlViewer = lazy(() => import('../scene-viewer').then((m) => ({ default: m.ObjMtlViewer })))

  type Mode = 'demo' | 'upload'

  function summarizeFeatures(raw: Record<string, unknown> | null): { label: string; count: number }[] {
    if (!raw) return []
    return Object.entries(raw)
      .filter(([, v]) => Array.isArray(v))
      .map(([k, v]) => ({ label: k.replace(/_/g, ' '), count: (v as unknown[]).length }))
  }

  export function BlueprintWorkspace() {
    const [mode, setMode] = useState<Mode>('demo')
    const [file, setFile] = useState<File | null>(null)
    const [realWidth, setRealWidth] = useState('32')
    const [wallHeight, setWallHeight] = useState('10')
    const [cellSize, setCellSize] = useState('3')
    const [darkThreshold, setDarkThreshold] = useState('155')
    const [kernelSize, setKernelSize] = useState('')
    const [minComponentArea, setMinComponentArea] = useState('')
    const [floorMode, setFloorMode] = useState<'bounds' | 'contour'>('bounds')
    const [wallColor, setWallColor] = useState('#f2eadf')
    const [floorColor, setFloorColor] = useState('#d7c3a5')
    const [includeFeatures, setIncludeFeatures] = useState(true)
    const [busy, setBusy] = useState(false)
    const [error, setError] = useState<string | null>(null)
    const [result, setResult] = useState<ReconstructSuccess | null>(null)
    const [cacheBust, setCacheBust] = useState(0)

    const overlaySrc = useMemo(() => {
      if (!result?.artifacts.debug_overlay) return ''
      return `${artifactUrl(result.artifacts.debug_overlay)}?t=${cacheBust}`
    }, [result, cacheBust])

    const objPreviewUrl = useMemo(() => {
      if (!result?.artifacts.obj) return ''
      return `${artifactUrl(result.artifacts.obj)}?t=${cacheBust}`
    }, [result, cacheBust])

    const mtlPreviewUrl = useMemo(() => {
      if (!result?.artifacts.mtl) return ''
      return `${artifactUrl(result.artifacts.mtl)}?t=${cacheBust}`
    }, [result, cacheBust])

    const run = useCallback(async () => {
      setError(null)
      setResult(null)
      if (mode === 'upload' && !file) {
        setError('Choose an image file, or switch to Demo mode.')
        return
      }
      setBusy(true)
      try {
        const fd = new FormData()
        if (mode === 'demo') {
          fd.append('demo', '1')
        } else if (file) {
          fd.append('image', file)
        }
        if (realWidth.trim()) fd.append('real_width', realWidth.trim())
        if (wallHeight.trim()) fd.append('wall_height', wallHeight.trim())
        if (cellSize.trim()) fd.append('cell_size', cellSize.trim())
        if (darkThreshold.trim()) fd.append('dark_threshold', darkThreshold.trim())
        if (kernelSize.trim()) fd.append('kernel_size', kernelSize.trim())
        if (minComponentArea.trim()) fd.append('min_component_area', minComponentArea.trim())
        fd.append('floor_mode', floorMode)
        fd.append('wall_color', wallColor)
        fd.append('floor_color', floorColor)
        if (!includeFeatures) fd.append('no_include_features', '1')

        const res = await postReconstruct(fd)
        if (!res.ok) {
          const fail = res as ReconstructFailure
          const detail = [fail.error, fail.stderr].filter(Boolean).join('\n')
          setError(detail || 'Request failed')
          return
        }
        setResult(res)
        setCacheBust(Date.now())
      } catch (e) {
        setError(e instanceof Error ? e.message : 'Network error — is the API running on port 5055?')
      } finally {
        setBusy(false)
      }
    }, [
      mode,
      file,
      realWidth,
      wallHeight,
      cellSize,
      darkThreshold,
      kernelSize,
      minComponentArea,
      floorMode,
      wallColor,
      floorColor,
      includeFeatures,
    ])

    const summary = summarizeFeatures(result?.features ?? null)

    return (
      <div className="workspace">
        <header className="workspace-header">
          <div className="workspace-brand">
            <span className="workspace-logo" aria-hidden />
            <div>
              <h1 className="workspace-title">{APP_NAME}</h1>
              <p className="workspace-sub">{APP_TAGLINE}</p>
            </div>
          </div>
          <p className="workspace-hint">
            Floorplan image → wall shell, masks, and Blender-ready OBJ. Start the API:{' '}
            <code className="inline-code">python blueprint_tool/server.py</code>
          </p>
        </header>

        <main className="workspace-main">
          <section className="panel">
            <h2 className="panel-title">1 · Source</h2>
            <div className="segmented">
              <button
                type="button"
                className={mode === 'demo' ? 'seg seg--on' : 'seg'}
                onClick={() => setMode('demo')}
              >
                Demo blueprint
              </button>
              <button
                type="button"
                className={mode === 'upload' ? 'seg seg--on' : 'seg'}
                onClick={() => setMode('upload')}
              >
                Upload image
              </button>
            </div>
            {mode === 'upload' && (
              <label className="file-label">
                <span className="file-label-text">Blueprint file</span>
                <input
                  type="file"
                  accept="image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp"
                  onChange={(e) => setFile(e.target.files?.[0] ?? null)}
                />
                {file && <span className="file-name">{file.name}</span>}
              </label>
            )}
            {mode === 'demo' && (
              <p className="panel-note">Uses the built-in demo floorplan from the Python tool.</p>
            )}
          </section>

          <section className="panel">
            <h2 className="panel-title">2 · Parameters</h2>
            <div className="field-grid">
              <label className="field">
                <span>Real-world width</span>
                <input value={realWidth} onChange={(e) => setRealWidth(e.target.value)} placeholder="32" />
                <small>Units for scale (feet, meters, or model units)</small>
              </label>
              <label className="field">
                <span>Wall height</span>
                <input value={wallHeight} onChange={(e) => setWallHeight(e.target.value)} />
              </label>
              <label className="field">
                <span>Cell size (px)</span>
                <input value={cellSize} onChange={(e) => setCellSize(e.target.value)} />
                <small>Lower = finer walls, heavier mesh</small>
              </label>
              <label className="field">
                <span>Dark threshold</span>
                <input value={darkThreshold} onChange={(e) => setDarkThreshold(e.target.value)} />
              </label>
              <label className="field">
                <span>Kernel size</span>
                <input
                  value={kernelSize}
                  onChange={(e) => setKernelSize(e.target.value)}
                  placeholder="auto if empty"
                />
              </label>
              <label className="field">
                <span>Min component area</span>
                <input
                  value={minComponentArea}
                  onChange={(e) => setMinComponentArea(e.target.value)}
                  placeholder="optional"
                />
              </label>
              <label className="field field--full">
                <span>Floor mode</span>
                <select value={floorMode} onChange={(e) => setFloorMode(e.target.value as 'bounds' | 'contour')}>
                  <option value="bounds">Bounds (default)</option>
                  <option value="contour">Contour</option>
                </select>
              </label>
              <label className="field">
                <span>Wall color</span>
                <input type="color" value={wallColor} onChange={(e) => setWallColor(e.target.value)} />
              </label>
              <label className="field">
                <span>Floor color</span>
                <input type="color" value={floorColor} onChange={(e) => setFloorColor(e.target.value)} />
              </label>
              <label className="field field--row field--full">
                <input
                  type="checkbox"
                  checked={includeFeatures}
                  onChange={(e) => setIncludeFeatures(e.target.checked)}
                />
                <span>Include doors, windows, stairs in the shell</span>
              </label>
            </div>
          </section>

          <section className="panel panel--action">
            <button type="button" className="btn-primary" disabled={busy} onClick={() => void run()}>
              {busy ? 'Reconstructing…' : 'Run reconstruction'}
            </button>
            {error && <pre className="error-block">{error}</pre>}
          </section>

          {result && (
            <section className="panel panel--wide">
              <h2 className="panel-title">3 · Output</h2>
              <p className="panel-note">
                Green = walls, blue = windows, cyan = door swings, red = stairs. Preview uses the same{' '}
                <code className="inline-code">.obj</code> + <code className="inline-code">.mtl</code> as Blender.
              </p>
              {objPreviewUrl && mtlPreviewUrl && (
                <Suspense
                  fallback={
                    <div className="viewer-3d-wrap viewer-3d-wrap--pending">
                      <div className="viewer-3d-head">
                        <h3 className="side-title">3D preview</h3>
                      </div>
                      <div className="viewer-3d-stage viewer-3d-stage--pending">Loading 3D viewer…</div>
                    </div>
                  }
                >
                <ObjMtlViewer
                  key={cacheBust}
                  objUrl={objPreviewUrl}
                  mtlUrl={mtlPreviewUrl}
                  electricalPlanVersion={cacheBust}
                />
                </Suspense>
              )}
              <div className="output-layout">
                <div className="output-preview">
                  <img src={overlaySrc} alt="Debug overlay: walls and detected features" />
                </div>
                <div className="output-side">
                  <h3 className="side-title">Downloads</h3>
                  <ul className="dl-list">
                    {dl(result.artifacts, 'obj', 'house_shell.obj')}
                    {dl(result.artifacts, 'mtl', 'house_shell.mtl')}
                    {dl(result.artifacts, 'features', 'features.json')}
                  </ul>
                  {summary.length > 0 && (
                    <>
                      <h3 className="side-title">Detected</h3>
                      <ul className="stat-list">
                        {summary.map((s) => (
                          <li key={s.label}>
                            <span>{s.label}</span>
                            <strong>{s.count}</strong>
                          </li>
                        ))}
                      </ul>
                    </>
                  )}
                </div>
              </div>
            </section>
          )}
        </main>
      </div>
    )
  }

  function dl(artifacts: ReconstructArtifacts, key: keyof ReconstructArtifacts, label: string) {
    const href = artifactUrl(artifacts[key])
    return (
      <li key={key}>
        <a href={href} download={label} className="dl-link">
          {label}
        </a>
      </li>
    )
  }
