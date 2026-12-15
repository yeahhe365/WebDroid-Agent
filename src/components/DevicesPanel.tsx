import { Cable, Smartphone } from 'lucide-react'
import type { useDeviceController } from '../hooks/useDeviceController'
import { isWebUsbSupported } from '../adapters/webUsbSupport'

type Props = {
  devices: ReturnType<typeof useDeviceController>['devices']
  zh: boolean
}

export function DevicesPanel({ devices, zh }: Props) {
  const { activeId, available, busy, error, addDevice, selectDevice, removeDevice } = devices
  const supported = isWebUsbSupported()
  return (
    <div className="studio-stack">
      <div className="studio-row">
        <strong aria-live="polite">{zh ? `已连接 ${available.length} 台设备` : `${available.length} connected`}</strong>
        <button type="button" className="primary" disabled={busy || !supported} onClick={addDevice}>
          <Cable size={16} aria-hidden="true" />{zh ? '添加设备' : 'Add device'}
        </button>
      </div>
      {!supported ? (
        <p className="studio-note">{zh ? '需要使用支持 WebUSB 的 Chrome 或 Edge 浏览器。' : 'Use Chrome or Edge with WebUSB support.'}</p>
      ) : !available.length ? (
        <p className="studio-note">{zh ? '使用 USB 连接手机，开启 USB 调试后添加设备，在手机上确认授权。' : 'Connect a phone over USB, enable USB debugging, then add it and approve the prompt on the phone.'}</p>
      ) : (
        <p className="studio-note">{zh
          ? '只操作当前设备。切换时会重新读取画面，当前设备断开后请手动选择另一台。'
          : 'Only the selected phone receives commands. Switching refreshes the preview. Select another phone if the current one disconnects.'}</p>
      )}
      {error && <p role="alert">{error}</p>}
      {available.map(({ id, name, serial, shortId }) => {
        const active = id === activeId
        return (
          <section className="studio-card studio-stack" key={id} aria-label={`${name} ${serial}`.trim()} aria-current={active || undefined}>
            <div className="studio-row">
              <Smartphone size={17} aria-hidden="true" />
              <strong style={{ flex: 1, overflowWrap: 'anywhere' }}>{name}</strong>
              <small>{shortId}</small>
              <span className={active ? 'status ok' : 'status'}>{active
                ? zh ? '当前设备' : 'Selected'
                : zh ? '待命' : 'Standby'}</span>
            </div>
            <small className="studio-note" style={{ overflowWrap: 'anywhere' }}>{serial.trim()
              ? `${zh ? '序列号' : 'Serial'} · ${serial}`
              : zh ? '缺少可靠的序列号。仅本次连接可用，无法跨连接恢复任务、绑定工作流或录制回放路线。'
                : 'No reliable serial number available. This phone is usable only for this connection. You cannot resume tasks after reconnecting, bind workflows, or record and replay routes.'}</small>
            <div className="studio-row">
              {active && devices.retryCapture && <button type="button" disabled={busy} onClick={devices.retryCapture}>
                {zh ? '刷新画面' : 'Refresh screen'}
              </button>}
              {!active && <button type="button" disabled={busy} onClick={() => selectDevice(id)}>
                {zh ? '切换到此设备' : 'Select device'}
              </button>}
              <button type="button" disabled={busy} onClick={() => removeDevice(id)}>{zh ? '断开连接' : 'Disconnect'}</button>
            </div>
          </section>
        )
      })}
    </div>
  )
}
