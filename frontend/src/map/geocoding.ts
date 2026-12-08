import { loadBaiduMapSdk } from './baidu'
import { fromBaiduCoordinates } from './coordinates'

declare const BMap: any

function cityForAddress(address: string) {
  return address.match(/[\u3400-\u9fff]{2,8}市/)?.[0] ?? '杭州市'
}

/** Resolve a Chinese address through the existing Baidu Maps browser SDK. */
export async function geocodeAddress(address: string) {
  await loadBaiduMapSdk()

  return new Promise<{ lng: number; lat: number } | null>((resolve, reject) => {
    try {
      const geocoder = new BMap.Geocoder()
      geocoder.getPoint(address, (point: { lng: number; lat: number } | null) => {
        if (!point) {
          resolve(null)
          return
        }
        resolve(fromBaiduCoordinates(point.lng, point.lat))
      }, cityForAddress(address))
    } catch (error) {
      reject(error)
    }
  })
}
