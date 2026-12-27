import type { ModelMeter } from './model-meter.ts'

let active: ModelMeter | undefined
export function setModelMeterBridge(meter: ModelMeter | undefined): () => void {
  active = meter
  return () => { if (active === meter) active = undefined }
}
export function activeModelMeter(): ModelMeter | undefined { return active }
