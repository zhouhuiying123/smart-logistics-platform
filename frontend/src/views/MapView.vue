<script setup lang="ts">
import { ref, onMounted, onUnmounted, computed, watch, nextTick } from 'vue'
// 百度地图 JS API 由 loadBaiduMapSdk() 动态加载。
declare const BMap: any
import { ordersApi, type Order } from '@/api/orders'
import { vehiclesApi, type Vehicle } from '@/api/vehicles'
import { driversApi, type Driver } from '@/api/drivers'
import { dispatchApi, type DispatchTask } from '@/api/dispatch'
import { vrpApi, type OptimizeResult, type ConfirmRequest } from '@/api/vrp'
import { loadBaiduMapSdk } from '@/map/baidu'
import { useTracking } from '@/composables/tracking'
import { toBaiduCoordinates } from '@/map/coordinates'
import { ORDER_STATUS_LABEL, VEHICLE_STATUS_LABEL, DRIVER_STATUS_LABEL } from '@/constants/status'

// 辅助：生成带颜色的圆形 SVG data URI 图标（用于 BMap.Marker）
function makeCircleIcon(color: string, size = 18) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"><circle cx="${size/2}" cy="${size/2}" r="${size/2-2}" fill="${color}" stroke="white" stroke-width="2"/></svg>`
  return 'data:image/svg+xml;base64,' + btoa(unescape(encodeURIComponent(svg)))
}

function makeSequenceIcon(color: string, sequence: number) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="30" height="30" viewBox="0 0 30 30"><circle cx="15" cy="15" r="12" fill="${color}" stroke="white" stroke-width="3"/><text x="15" y="19" text-anchor="middle" font-family="Arial,sans-serif" font-size="11" font-weight="700" fill="white">${sequence}</text></svg>`
  return 'data:image/svg+xml;base64,' + btoa(unescape(encodeURIComponent(svg)))
}

// ======== 状态 ========
const mapContainer = ref<HTMLElement | null>(null)
const mapAreaElement = ref<HTMLElement | null>(null)
const panelElement = ref<HTMLElement | null>(null)
const panelPosition = ref({ left: 16, top: 16 })
const panelCollapsed = ref(false)
const isPanelDragging = ref(false)
let panelResizeObserver: ResizeObserver | null = null
let panelSaveTimer: ReturnType<typeof setTimeout> | null = null
let panelDrag: { pointerId: number; startX: number; startY: number; originLeft: number; originTop: number } | null = null
const PANEL_LAYOUT_KEY = 'logistics-route-panel-layout'
let map: any = null  // BMap.Map
// 覆盖物集合，由 BMap.Map 直接 addOverlay/removeOverlay
const ordersOverlays: any[] = []
const taskRouteOverlays: any[] = []
const previewRouteOverlays: any[] = []

const orders = ref<Order[]>([])
const vehicles = ref<Vehicle[]>([])
const drivers = ref<Driver[]>([])
const tasks = ref<DispatchTask[]>([])
const pendingOrders = computed(() => orders.value.filter((order) => order.status === 'PENDING'))
function priorityLabel(priority?: number) {
  if ((priority ?? 0) >= 2) return '紧急'
  if (priority === 1) return '优先'
  return '普通'
}
function priorityClass(priority?: number) {
  if ((priority ?? 0) >= 2) return 'urgent'
  if (priority === 1) return 'priority'
  return 'normal'
}
const otherOrderStatusGroups = computed(() =>
  (['ASSIGNED', 'IN_TRANSIT', 'DELIVERED', 'FAILED', 'CANCELLED'] as const)
    .map((status) => ({
      status,
      label: ORDER_STATUS_LABEL[status] ?? status,
      orders: orders.value.filter((order) => order.status === status),
    }))
    .filter((group) => group.orders.length > 0),
)
const availableVehicles = computed(() => vehicles.value.filter((vehicle) => vehicle.status === 'IDLE'))
const otherVehicleStatusGroups = computed(() =>
  (['ON_DUTY', 'MAINTENANCE'] as const)
    .map((status) => ({
      status,
      label: VEHICLE_STATUS_LABEL[status] ?? status,
      vehicles: vehicles.value.filter((vehicle) => vehicle.status === status),
    }))
    .filter((group) => group.vehicles.length > 0),
)

const selectedOrderIds = ref<number[]>([])
const selectedVehicleIds = ref<number[]>([])
type DeliveryPreference = 'economy' | 'fast' | 'balanced'
const selectedPreference = ref<DeliveryPreference>('balanced')
const preferenceAlgorithm: Record<DeliveryPreference, 'CVRP-GA' | 'VRPTW-GA' | 'NSGA-II'> = {
  economy: 'CVRP-GA',
  fast: 'VRPTW-GA',
  balanced: 'NSGA-II',
}
const preferenceLabels: Record<DeliveryPreference, string> = {
  economy: '省钱优先',
  fast: '时效优先',
  balanced: '均衡推荐',
}
const optimizeButtonLabel = computed(() => `生成${preferenceLabels[selectedPreference.value]}路线`)
const DEFAULT_ESTIMATED_COST_PER_KM = 2
const ESTIMATED_SPEED_KMH = 30
const DEFAULT_DEPARTURE_MINUTES = 480
const savedCostRate = localStorage.getItem('logistics-estimated-cost-per-km')
const estimatedCostPerKm = ref(
  savedCostRate !== null && Number.isFinite(Number(savedCostRate))
    ? Math.max(0, Number(savedCostRate))
    : DEFAULT_ESTIMATED_COST_PER_KM,
)
watch(estimatedCostPerKm, (rate) => {
  if (Number.isFinite(rate) && rate >= 0) {
    localStorage.setItem('logistics-estimated-cost-per-km', String(rate))
  }
})

const optimizing = ref(false)
const confirmLoading = ref(false)
const preview = ref<OptimizeResult | null>(null)
const selectedSolution = ref<string>('')
const assignments = ref<Array<{ vehicleId: number; driverId: number }>>([])

const toast = ref('')
const mapError = ref('')
const depot = { lng: 120.16, lat: 30.26 }
const ROUTE_PALETTE = ['#1b4d7a', '#2e6fa3', '#3e8ab8', '#5fa8c9', '#84c1d9', '#a9d6e5']

watch(selectedPreference, () => {
  if (!preview.value) return
  preview.value = null
  selectedSolution.value = ''
  previewRouteOverlays.forEach((overlay) => map?.removeOverlay(overlay))
  previewRouteOverlays.length = 0
  toast.value = '配送偏好已更改，请重新生成路线方案'
})

const previewLegend = computed(() => {
  if (!preview.value || !selectedSolution.value) return []
  const solution = preview.value.solutions.find((s) => s.id === selectedSolution.value)
  if (!solution) return []
  return solution.routes.map((route, i) => ({
    vehicleId: route.vehicleId,
    color: ROUTE_PALETTE[i % ROUTE_PALETTE.length],
    stopCount: route.stops.length,
  }))
})
function haversineMeters(a: { lng: number; lat: number }, b: { lng: number; lat: number }) {
  const radians = (degrees: number) => degrees * Math.PI / 180
  const latDelta = radians(b.lat - a.lat)
  const lngDelta = radians(b.lng - a.lng)
  const firstLat = radians(a.lat)
  const secondLat = radians(b.lat)
  const haversine = Math.sin(latDelta / 2) ** 2
    + Math.cos(firstLat) * Math.cos(secondLat) * Math.sin(lngDelta / 2) ** 2
  return 2 * 6_371_008.8 * Math.asin(Math.sqrt(haversine))
}

function estimateRouteTiming(route: OptimizeResult['solutions'][number]['routes'][number]) {
  let elapsedMinutes = 0
  let lastDeliveryMinutes = 0
  let lateMinutes = 0
  let previousPoint = depot

  for (const stop of route.stops) {
    elapsedMinutes += haversineMeters(previousPoint, stop) / 1000 / ESTIMATED_SPEED_KMH * 60
    const order = orders.value.find((item) => item.id === stop.orderId)
    const customer = order?.customer
    const deliveryStart = order?.deliveryWindowStart ?? customer?.timeWindowStart
    const deliveryEnd = order?.deliveryWindowEnd ?? customer?.timeWindowEnd
    if (deliveryStart !== undefined) {
      elapsedMinutes = Math.max(elapsedMinutes, deliveryStart - DEFAULT_DEPARTURE_MINUTES)
    }
    if (deliveryEnd !== undefined) {
      lateMinutes += Math.max(0, elapsedMinutes - deliveryEnd)
    }
    lastDeliveryMinutes = elapsedMinutes
    elapsedMinutes += customer?.serviceTime ?? 0
    previousPoint = stop
  }

  elapsedMinutes += haversineMeters(previousPoint, depot) / 1000 / ESTIMATED_SPEED_KMH * 60
  return { lastDeliveryMinutes, routeDurationMinutes: elapsedMinutes, lateMinutes }
}

const rankedSolutions = computed(() => {
  if (!preview.value) return []
  const estimates = preview.value.solutions.map((solution) => {
    const routeTimings = solution.routes.map(estimateRouteTiming)
    return {
      ...solution,
      estimatedCost: solution.totalDistance / 1000 * estimatedCostPerKm.value,
      estimatedDeliveryMinutes: Math.max(0, ...routeTimings.map((timing) => timing.lastDeliveryMinutes)),
      estimatedRouteDurationMinutes: Math.max(0, ...routeTimings.map((timing) => timing.routeDurationMinutes)),
      estimatedLateMinutes: Math.max(0, ...routeTimings.map((timing) => timing.lateMinutes)),
      vehicleCount: solution.routes.length,
    }
  })

  if (selectedPreference.value === 'economy') {
    return estimates.sort((a, b) => a.estimatedCost - b.estimatedCost)
  }
  if (selectedPreference.value === 'fast') {
    return estimates.sort((a, b) => a.estimatedDeliveryMinutes - b.estimatedDeliveryMinutes)
  }

  const range = (values: number[]) => ({ min: Math.min(...values), max: Math.max(...values) })
  const distanceRange = range(estimates.map((solution) => solution.totalDistance))
  const timeRange = range(estimates.map((solution) => solution.estimatedDeliveryMinutes))
  const vehicleRange = range(estimates.map((solution) => solution.vehicleCount))
  const normalized = (value: number, bounds: { min: number; max: number }) =>
    bounds.max === bounds.min ? 0 : (value - bounds.min) / (bounds.max - bounds.min)
  return estimates.sort((a, b) => {
    const score = (solution: typeof a) =>
      normalized(solution.totalDistance, distanceRange) * 0.45
      + normalized(solution.estimatedDeliveryMinutes, timeRange) * 0.45
      + normalized(solution.vehicleCount, vehicleRange) * 0.1
    return score(a) - score(b)
  })
})
const recommendedSolutionId = computed(() => rankedSolutions.value.find((solution) => solution.feasible)?.id ?? '')
const selectedEstimate = computed(() => rankedSolutions.value.find((solution) => solution.id === selectedSolution.value))

function getRouteStopDetails(route: OptimizeResult['solutions'][number]['routes'][number]) {
  return route.stops.map((stop, index) => ({
    stop,
    sequence: stop.seq ?? index + 1,
    order: orders.value.find((order) => order.id === stop.orderId),
  }))
}

function getVehicleLabel(vehicleId: number) {
  const vehicle = vehicles.value.find((item) => item.id === vehicleId)
  return vehicle ? `#${vehicle.id} ${vehicle.plate}` : `车辆 #${vehicleId}`
}

function formatDuration(minutes: number) {
  const rounded = Math.max(0, Math.round(minutes))
  const hours = Math.floor(rounded / 60)
  const remainingMinutes = rounded % 60
  return hours ? `${hours}小时${remainingMinutes}分钟` : `${remainingMinutes}分钟`
}

function formatEstimatedTime(minutesAfterDeparture: number) {
  const totalMinutes = DEFAULT_DEPARTURE_MINUTES + Math.round(minutesAfterDeparture)
  const hour = Math.floor(totalMinutes / 60) % 24
  const minute = totalMinutes % 60
  const dayPrefix = totalMinutes >= 1440 ? '次日 ' : ''
  return `${dayPrefix}${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`
}
const { events } = useTracking()

function mapPoint(lng: number, lat: number) {
  const coordinate = toBaiduCoordinates(lng, lat)
  return new BMap.Point(coordinate.lng, coordinate.lat)
}

function clampPanelPosition(left: number, top: number) {
  const area = mapAreaElement.value
  const panel = panelElement.value
  if (!area || !panel) return { left, top }
  return {
    left: Math.max(0, Math.min(left, area.clientWidth - panel.offsetWidth)),
    top: Math.max(0, Math.min(top, area.clientHeight - panel.offsetHeight)),
  }
}

function savePanelLayout() {
  const panel = panelElement.value
  if (!panel) return
  localStorage.setItem(PANEL_LAYOUT_KEY, JSON.stringify({
    ...panelPosition.value,
    width: panel.offsetWidth,
    height: panel.offsetHeight,
    collapsed: panelCollapsed.value,
  }))
}

function startPanelDrag(event: PointerEvent) {
  if (event.button !== 0 || (event.target as HTMLElement).closest('button')) return
  event.preventDefault()
  panelDrag = {
    pointerId: event.pointerId,
    startX: event.clientX,
    startY: event.clientY,
    originLeft: panelPosition.value.left,
    originTop: panelPosition.value.top,
  }
  isPanelDragging.value = true
  ;(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
}

function movePanel(event: PointerEvent) {
  if (!panelDrag || panelDrag.pointerId !== event.pointerId) return
  panelPosition.value = clampPanelPosition(
    panelDrag.originLeft + event.clientX - panelDrag.startX,
    panelDrag.originTop + event.clientY - panelDrag.startY,
  )
}

function endPanelDrag(event: PointerEvent) {
  if (!panelDrag || panelDrag.pointerId !== event.pointerId) return
  panelDrag = null
  isPanelDragging.value = false
  savePanelLayout()
}

function resizePanel(direction: -1 | 1) {
  const area = mapAreaElement.value
  const panel = panelElement.value
  if (!area || !panel || panelCollapsed.value) return
  const maxWidth = Math.max(280, area.clientWidth - 24)
  const maxHeight = Math.max(220, area.clientHeight - 24)
  panel.style.width = `${Math.max(Math.min(320, maxWidth), Math.min(maxWidth, panel.offsetWidth + direction * 48))}px`
  panel.style.height = `${Math.max(Math.min(260, maxHeight), Math.min(maxHeight, panel.offsetHeight + direction * 48))}px`
  panelPosition.value = clampPanelPosition(panelPosition.value.left, panelPosition.value.top)
  savePanelLayout()
}

function restorePanelLayout() {
  try {
    const saved = JSON.parse(localStorage.getItem(PANEL_LAYOUT_KEY) ?? 'null')
    if (!saved || typeof saved !== 'object') return
    if (Number.isFinite(saved.left) && Number.isFinite(saved.top)) {
      panelPosition.value = { left: saved.left, top: saved.top }
    }
    const area = mapAreaElement.value
    const panel = panelElement.value
    if (area && panel) {
      if (Number.isFinite(saved.width)) panel.style.width = `${Math.max(280, Math.min(saved.width, area.clientWidth - 24))}px`
      if (Number.isFinite(saved.height)) panel.style.height = `${Math.max(220, Math.min(saved.height, area.clientHeight - 24))}px`
    }
    panelCollapsed.value = saved.collapsed === true
  } catch {
    localStorage.removeItem(PANEL_LAYOUT_KEY)
  }
  nextTick(() => { panelPosition.value = clampPanelPosition(panelPosition.value.left, panelPosition.value.top) })
}

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character]!)
}

// ======== 数据加载 ========
async function loadAll(resetSelection = true) {
  const [o, v, d, t] = await Promise.all([
    ordersApi.findAll(),
    vehiclesApi.findAll(),
    driversApi.findAll(),
    dispatchApi.findAll(),
  ])
  orders.value = o as Order[]
  vehicles.value = v as Vehicle[]
  drivers.value = d as Driver[]
  tasks.value = t as DispatchTask[]
  // 默认选中 PENDING 订单
  if (resetSelection) {
    selectedOrderIds.value = orders.value.filter((o) => o.status === 'PENDING').map((o) => o.id)
    selectedVehicleIds.value = vehicles.value.filter((v) => v.status === 'IDLE').map((v) => v.id)
    const availableDrivers = drivers.value.filter((driver) => driver.status === 'AVAILABLE')
    assignments.value = selectedVehicleIds.value.map((vid) => ({
      vehicleId: vid,
      driverId: availableDrivers.shift()?.id ?? 0,
    }))
  } else {
    const pendingIds = new Set(orders.value.filter((order) => order.status === 'PENDING').map((order) => order.id))
    const idleVehicleIds = new Set(vehicles.value.filter((vehicle) => vehicle.status === 'IDLE').map((vehicle) => vehicle.id))
    selectedOrderIds.value = selectedOrderIds.value.filter((id) => pendingIds.has(id))
    selectedVehicleIds.value = selectedVehicleIds.value.filter((id) => idleVehicleIds.has(id))
    assignments.value = assignments.value.map((assignment) => ({
      ...assignment,
      driverId: drivers.value.some((driver) => driver.id === assignment.driverId && driver.status === 'AVAILABLE') ? assignment.driverId : 0,
    }))
  }
}

// ======== 地图 ========
function initMap() {
  if (!mapContainer.value || map) return
  if (typeof BMap === 'undefined') {
    mapError.value = '百度地图 SDK 未加载。请检查网络、浏览器控制台和百度地图 AK 的域名白名单。'
    return
  }
  // Limit the initial view to Hangzhou and use the default street basemap.
  map = new BMap.Map(mapContainer.value)
  map.centerAndZoom(mapPoint(120.1551, 30.2741), 11)
  map.enableScrollWheelZoom(true)
  map.addControl(new BMap.NavigationControl())
}

// ======== 订单点 ========
function drawOrders() {
  if (!map) return
  ordersOverlays.forEach((o) => map!.removeOverlay(o))
  ordersOverlays.length = 0
  orders.value.forEach((o) => {
    if (!o.customer) return
    const c = o.customer  // 提取到局部变量，闭包内 TS 不再报 undefined
    const color = statusColor(o.status)
    const point = mapPoint(c.lng, c.lat)
    const marker = new BMap.Marker(point)
    const icon = new BMap.Icon(
      makeCircleIcon(color),
      new BMap.Size(18, 18),
      { anchor: new BMap.Size(9, 9) }
    )
    marker.setIcon(icon)
    marker.addEventListener('click', () => {
      const info = new BMap.InfoWindow(
        `<b>${escapeHtml(c.name)}</b><br/>订单 #${o.id} · ${o.status}<br/>${escapeHtml(c.address ?? '')}`,
        { width: 220, height: 0 }
      )
      map!.openInfoWindow(info, point)
    })
    map.addOverlay(marker)
    ordersOverlays.push(marker)
  })
}

function drawDepot() {
  if (!map) return
  const label = new BMap.Label('仓库', {
    position: mapPoint(depot.lng, depot.lat),
    offset: new BMap.Size(-18, -12),
  })
  label.setStyle({
    background: '#142e4d',
    color: '#fff',
    border: 'none',
    borderRadius: '4px',
    padding: '3px 10px',
    fontSize: '12px',
    fontWeight: '600',
  })
  map.addOverlay(label)
}

// ======== 任务路线 ========
async function drawTasks() {
  if (!map) return
  taskRouteOverlays.forEach((o) => map!.removeOverlay(o))
  taskRouteOverlays.length = 0
  const allPoints: any[] = []
  for (const task of tasks.value) {
    if (!task.stops || task.stops.length === 0) {
      try {
        const full = await dispatchApi.findOne(task.id)
        Object.assign(task, full)
      } catch { /* ignore */ }
    }
    if (!task.stops?.length) continue
    const points = [
      mapPoint(depot.lng, depot.lat),
      ...task.stops.map((s) => mapPoint(s.lng, s.lat)),
      mapPoint(depot.lng, depot.lat),
    ]
    allPoints.push(...points)
    const poly = new BMap.Polyline(points, {
      strokeColor: taskPolylineColor(task.status),
      strokeWeight: 4,
      strokeOpacity: 0.7,
    })
    map.addOverlay(poly)
    taskRouteOverlays.push(poly)
    task.stops.forEach((s, i) => {
      const circle = new BMap.Circle(mapPoint(s.lng, s.lat), 8,
        { strokeColor: '#fff', strokeWeight: 1, fillColor: '#1b4d7a', fillOpacity: 1 })
      circle.addEventListener('click', () => {
        const info = new BMap.InfoWindow(
          `停靠点 ${i + 1}<br/>订单 #${s.orderId}<br/>${s.arrived ? '已送达' : '待送达'}`,
          { width: 200, height: 0 }
        )
        map!.openInfoWindow(info, mapPoint(s.lng, s.lat))
      })
      map.addOverlay(circle)
      taskRouteOverlays.push(circle)
    })
  }
  if (allPoints.length > 0) {
    map.setViewport(allPoints)
  }
  startVehicleTracking()
}

function statusColor(s: Order['status']) {
  return { PENDING: '#8a97a6', ASSIGNED: '#2e6fa3', IN_TRANSIT: '#c07a1a', DELIVERED: '#2e8b57', FAILED: '#b23b32', CANCELLED: '#5a6b7c' }[s] ?? '#8a97a6'
}
function taskPolylineColor(s: DispatchTask['status']) {
  return { CREATED: '#8a97a6', ASSIGNED: '#2e6fa3', STARTED: '#c07a1a', COMPLETED: '#2e8b57', CANCELLED: '#5a6b7c' }[s] ?? '#8a97a6'
}

// ======== 路线优化 ========
async function runOptimize() {
  if (selectedOrderIds.value.length === 0 || selectedVehicleIds.value.length === 0) {
    toast.value = '请至少选择 1 个订单和 1 辆车'
    return
  }
  optimizing.value = true
  preview.value = null
  selectedSolution.value = ''
  try {
    const res = await vrpApi.optimize({
      orderIds: selectedOrderIds.value,
      vehicleIds: selectedVehicleIds.value,
      algorithm: preferenceAlgorithm[selectedPreference.value],
      depot,
    })
    const raw = res
    console.log('[VRP 原始响应]', JSON.stringify(raw, null, 2))
    const solutions = raw.algorithm === 'NSGA-II'
      ? (raw.solutions ?? []).map((solution) => ({
          id: solution.solutionId,
          algorithm: raw.algorithm,
          totalDistance: solution.totalDistance,
          totalCost: solution.totalCost ?? null,
          feasible: raw.status === 'FOUND',
          routes: solution.routes,
        }))
      : [{
          id: raw.solutionId ?? 'solution-1',
          algorithm: raw.algorithm,
          totalDistance: raw.totalDistance ?? 0,
          totalCost: raw.totalCost ?? null,
          feasible: raw.status === 'FOUND',
          routes: raw.routes ?? [],
        }]
    preview.value = {
      previewId: raw.previewId ?? '',
      solutions: solutions.map((solution) => ({
        ...solution,
        routes: solution.routes.map((route) => ({
          ...route,
          totalDistance: route.totalDistance ?? 0,
          stops: route.stops ?? [],
        })),
      })),
    }
    selectedSolution.value = raw.status === 'FOUND' ? recommendedSolutionId.value : ''
    toast.value = raw.status === 'FOUND'
      ? `已按“${preferenceLabels[selectedPreference.value]}”生成路线，可查看估算后确认方案`
      : '未找到完整方案，请增加车辆或调整订单'
  } catch (e: any) {
    toast.value = `优化失败：${e?.response?.data?.message ?? e.message}`
  } finally {
    optimizing.value = false
  }
}

function drawSelectedSolution() {
  if (!map) return
  previewRouteOverlays.forEach((o) => map!.removeOverlay(o))
  previewRouteOverlays.length = 0
  if (!preview.value || !selectedSolution.value) return
  const sol = preview.value.solutions.find((s) => s.id === selectedSolution.value)
  if (!sol) return
  const palette = ROUTE_PALETTE
  const allPoints: any[] = []
  sol.routes.forEach((vr, i) => {
    const stops = vr.stops.map((s) => mapPoint(s.lng, s.lat))
    if (stops.length === 0) return
    const points = [mapPoint(depot.lng, depot.lat), ...stops, mapPoint(depot.lng, depot.lat)]
    allPoints.push(...points)
    const color = palette[i % palette.length]
    const poly = new BMap.Polyline(points, {
      strokeColor: color,
      strokeWeight: 4,
      strokeStyle: 'dashed',
      strokeOpacity: 0.8,
    })
    map.addOverlay(poly)
    previewRouteOverlays.push(poly)
    vr.stops.forEach((s, j) => {
      const pt = mapPoint(s.lng, s.lat)
      const sequence = s.seq ?? j + 1
      const order = orders.value.find((item) => item.id === s.orderId)
      const marker = new BMap.Marker(pt, {
        icon: new BMap.Icon(makeSequenceIcon(color, sequence), new BMap.Size(30, 30), { anchor: new BMap.Size(15, 15) }),
      })
      marker.addEventListener('click', () => {
        const info = new BMap.InfoWindow(
          `<b>${escapeHtml(getVehicleLabel(vr.vehicleId))}</b><br/>第 ${sequence} 站<br/>订单 #${s.orderId}${order?.customer?.name ? `<br/>${escapeHtml(order.customer.name)}` : ''}`,
          { width: 220, height: 0 }
        )
        map!.openInfoWindow(info, pt)
      })
      map.addOverlay(marker)
      previewRouteOverlays.push(marker)
    })
  })
  if (allPoints.length > 0) map.setViewport(allPoints)
}

watch(selectedSolution, (solutionId) => {
  drawSelectedSolution()
  if (!preview.value || !solutionId) return
  const solution = preview.value.solutions.find((item) => item.id === solutionId)
  if (!solution) return
  const previous = new Map(assignments.value.map((item) => [item.vehicleId, item.driverId]))
  const usedDrivers = new Set<number>()
  assignments.value = solution.routes.map((route) => ({
    vehicleId: route.vehicleId,
    driverId: (() => {
      const previousDriverId = previous.get(route.vehicleId)
      const previousDriver = drivers.value.find((driver) => driver.id === previousDriverId && driver.status === 'AVAILABLE')
      const driver = previousDriver && !usedDrivers.has(previousDriver.id)
        ? previousDriver
        : drivers.value.find((candidate) => candidate.status === 'AVAILABLE' && !usedDrivers.has(candidate.id))
      if (!driver) return 0
      usedDrivers.add(driver.id)
      return driver.id
    })(),
  }))
})

// ======== 配送中车辆模拟定位（沿路线按开始时间插值移动，每 2s 刷新）========
let vehicleRefreshTimer: ReturnType<typeof setInterval> | null = null
const vehicleMarkers: any[] = []

function clearVehicleMarkers() {
  vehicleMarkers.forEach((m) => map?.removeOverlay(m))
  vehicleMarkers.length = 0
}

function routeTotalDistance(points: any[]): number {
  let total = 0
  for (let i = 1; i < points.length; i++) total += map.getDistance(points[i - 1], points[i])
  return total
}

function positionAtProgress(points: any[], progress: number) {
  if (points.length < 2) return { point: points[0], percent: 0, meters: 0 }
  const total = routeTotalDistance(points)
  const target = total * Math.min(1, Math.max(0, progress))
  let acc = 0
  for (let i = 1; i < points.length; i++) {
    const seg = map.getDistance(points[i - 1], points[i])
    if (acc + seg >= target) {
      const sp = seg > 0 ? (target - acc) / seg : 0
      return {
        point: new BMap.Point(
          points[i - 1].lng + (points[i].lng - points[i - 1].lng) * sp,
          points[i - 1].lat + (points[i].lat - points[i - 1].lat) * sp,
        ),
        percent: Math.round((target / total) * 100),
        meters: Math.round(target),
      }
    }
    acc += seg
  }
  return { point: points[points.length - 1], percent: 100, meters: Math.round(total) }
}

function updateVehicleMarkers() {
  if (!map) return
  clearVehicleMarkers()
  for (const task of tasks.value.filter((t) => t.status === 'STARTED' && t.startTime && t.stops?.length)) {
    const stops = task.stops ?? []
    if (stops.length === 0) continue
    const points = [mapPoint(depot.lng, depot.lat), ...stops.map((s) => mapPoint(s.lng, s.lat)), mapPoint(depot.lng, depot.lat)]
    const totalMeters = routeTotalDistance(points) || task.totalDist || 5000
    const totalMs = (totalMeters / 30000) * 3600000  // 30km/h 估算总时长
    const progress = Math.min(1, Math.max(0, (Date.now() - new Date(task.startTime!).getTime()) / totalMs))
    const pos = positionAtProgress(points, progress)
    const vehicle = vehicles.value.find((v) => v.id === task.vehicleId)
    const driver = drivers.value.find((d) => d.id === task.driverId)
    const marker = new BMap.Marker(pos.point, { icon: new BMap.Icon(makeCircleIcon('#d1660d', 20), new BMap.Size(20, 20), { anchor: new BMap.Size(10, 10) }) })
    marker.setLabel(new BMap.Label(`${vehicle?.plate ?? `#${task.vehicleId}`}`, { offset: new BMap.Size(14, -6), style: { background: 'rgba(20,46,77,0.92)', color: '#fff', border: 'none', borderRadius: '4px', padding: '2px 8px', fontSize: '11px' } }))
    marker.addEventListener('click', () => map.openInfoWindow(new BMap.InfoWindow(`<b>${escapeHtml(vehicle?.plate ?? '')}</b><br/>司机：${escapeHtml(driver?.name ?? '')}<br/>模拟行驶进度：${pos.percent}%<br/>已行驶约 ${pos.meters}m`, { width: 220 }), pos.point))
    map.addOverlay(marker)
    vehicleMarkers.push(marker)
  }
}

function startVehicleTracking() { stopVehicleTracking(); updateVehicleMarkers(); vehicleRefreshTimer = setInterval(updateVehicleMarkers, 2000) }
function stopVehicleTracking() { if (vehicleRefreshTimer) { clearInterval(vehicleRefreshTimer); vehicleRefreshTimer = null } clearVehicleMarkers() }

let refreshTimer: ReturnType<typeof setTimeout> | undefined
watch(events, () => {
  if (refreshTimer) clearTimeout(refreshTimer)
  refreshTimer = setTimeout(async () => {
    try {
      if (preview.value) {
        preview.value = null
        selectedSolution.value = ''
        previewRouteOverlays.forEach((overlay) => map?.removeOverlay(overlay))
        previewRouteOverlays.length = 0
        toast.value = '任务状态已变化，旧路线方案已清除，请重新优化后再确认'
      }
      await loadAll(false)
      drawOrders()
      await drawTasks()
      drawSelectedSolution()
    } catch (e: any) {
      toast.value = `实时刷新失败：${e?.response?.data?.message ?? e?.message ?? '未知错误'}`
    }
  }, 100)
}, { deep: true })

async function confirmSolution() {
  const selected = preview.value?.solutions.find((solution) => solution.id === selectedSolution.value)
  if (!preview.value?.previewId || !selectedSolution.value || !selected?.feasible) {
    toast.value = '当前没有可确认的完整路线，请重新优化并选择可行方案'
    return
  }
  const payload: ConfirmRequest = {
    previewId: preview.value.previewId,
    solutionId: selectedSolution.value,
    assignments: assignments.value.filter((a) => a.driverId > 0 && a.vehicleId > 0),
  }
  const selectedRoutes = selected.routes
  if (payload.assignments.length !== selectedRoutes.length || new Set(payload.assignments.map((item) => item.driverId)).size !== payload.assignments.length) {
    toast.value = '请为每条路线分配一名不同的可用司机'
    return
  }
  confirmLoading.value = true
  try {
    const res = await vrpApi.confirm(payload)
    toast.value = `已创建 ${res.tasks.length} 个调度任务`
    preview.value = null
    selectedSolution.value = ''
    previewRouteOverlays.forEach((o) => map?.removeOverlay(o)); previewRouteOverlays.length = 0
    await loadAll()
    await drawTasks()
  } catch (e: any) {
    toast.value = `确认失败：${e?.response?.data?.message ?? e.message}`
  } finally {
    confirmLoading.value = false
  }
}

onMounted(async () => {
  restorePanelLayout()
  await nextTick()
  if (panelElement.value) {
    panelResizeObserver = new ResizeObserver(() => {
      panelPosition.value = clampPanelPosition(panelPosition.value.left, panelPosition.value.top)
      if (!panelCollapsed.value) {
        if (panelSaveTimer) clearTimeout(panelSaveTimer)
        panelSaveTimer = setTimeout(savePanelLayout, 180)
      }
    })
    panelResizeObserver.observe(panelElement.value)
  }
  window.addEventListener('resize', clampPanelOnWindowResize)
  const dataLoad = loadAll().then(() => true).catch((e: any) => {
    toast.value = `页面数据加载失败：${e?.response?.data?.message ?? e?.message ?? '未知错误'}`
    return false
  })
  try {
    await loadBaiduMapSdk()
    initMap()
  } catch (e: any) {
    mapError.value = e?.message ?? '百度地图初始化失败'
  }
  const dataLoaded = await dataLoad
  if (!map || !dataLoaded) return
  drawDepot()
  drawOrders()
  await drawTasks()
})

function clampPanelOnWindowResize() {
  panelPosition.value = clampPanelPosition(panelPosition.value.left, panelPosition.value.top)
}

onUnmounted(() => {
  stopVehicleTracking()
  if (refreshTimer) clearTimeout(refreshTimer)
  if (panelSaveTimer) clearTimeout(panelSaveTimer)
  panelResizeObserver?.disconnect()
  window.removeEventListener('resize', clampPanelOnWindowResize)
})
</script>

<template>
  <div class="map-page">
    <!-- 地图上的可移动路线控制面板 -->
    <section ref="mapAreaElement" class="map-area">
      <div ref="mapContainer" class="map" />
      <aside
        ref="panelElement"
        class="panel"
        :class="{ collapsed: panelCollapsed, dragging: isPanelDragging }"
        :style="{ left: `${panelPosition.left}px`, top: `${panelPosition.top}px` }"
        aria-label="路线优化操作面板"
      >
        <header
          class="panel-header"
          :class="{ 'is-dragging': isPanelDragging }"
          @pointerdown="startPanelDrag"
          @pointermove="movePanel"
          @pointerup="endPanelDrag"
          @pointercancel="endPanelDrag"
        >
          <span class="drag-grip" aria-hidden="true">⠿</span>
          <h3>路线优化操作面板</h3>
          <div class="panel-tools" @pointerdown.stop>
            <button type="button" aria-label="缩小面板" title="缩小面板" :disabled="panelCollapsed" @click="resizePanel(-1)">−</button>
            <button type="button" aria-label="放大面板" title="放大面板" :disabled="panelCollapsed" @click="resizePanel(1)">+</button>
            <button type="button" :aria-label="panelCollapsed ? '展开面板' : '收起面板'" :aria-expanded="!panelCollapsed" :title="panelCollapsed ? '展开面板' : '收起面板'" @click="panelCollapsed = !panelCollapsed; savePanelLayout()">{{ panelCollapsed ? '▢' : '—' }}</button>
          </div>
        </header>
        <div v-if="!panelCollapsed" class="panel-body">

      <section class="group">
        <div class="group-title">你更看重什么？</div>
        <div class="preference-list" role="group" aria-label="配送偏好">
          <button type="button" class="preference-card" :class="{ active: selectedPreference === 'economy' }" :aria-pressed="selectedPreference === 'economy'" :disabled="optimizing" @click="selectedPreference = 'economy'">
            <span class="preference-icon" aria-hidden="true">¥</span>
            <span class="preference-copy"><strong>省钱优先</strong><small>尽量缩短总里程，降低参考配送成本</small></span>
          </button>
          <button type="button" class="preference-card" :class="{ active: selectedPreference === 'fast' }" :aria-pressed="selectedPreference === 'fast'" :disabled="optimizing" @click="selectedPreference = 'fast'">
            <span class="preference-icon time" aria-hidden="true">↗</span>
            <span class="preference-copy"><strong>时效优先</strong><small>优先考虑客户时间窗，减少预计迟到</small></span>
          </button>
          <button type="button" class="preference-card" :class="{ active: selectedPreference === 'balanced' }" :aria-pressed="selectedPreference === 'balanced'" :disabled="optimizing" @click="selectedPreference = 'balanced'">
            <span class="preference-icon balance" aria-hidden="true">✦</span>
            <span class="preference-copy"><strong>均衡推荐</strong><small>综合参考成本、送达时间和车辆数量</small></span>
            <span class="recommended-tag">推荐</span>
          </button>
        </div>
        <label class="rate-control" for="cost-rate">
          <span>每公里参考成本</span>
          <span class="rate-input-wrap"><span>¥</span><input id="cost-rate" v-model.number="estimatedCostPerKm" type="number" min="0" step="0.5" inputmode="decimal" aria-describedby="cost-rate-note" /></span>
        </label>
        <p id="cost-rate-note" class="estimate-note">默认值仅作演示，可按你的业务标准调整；不是正式报价。</p>
      </section>

      <section class="group">
        <div class="group-title">待分配订单 ({{ pendingOrders.length }})</div>
        <p v-if="!pendingOrders.length" class="empty-hint">没有待分配订单。请先到“基础数据”添加订单。</p>
        <label class="toggle">
          <input type="checkbox" :checked="pendingOrders.length > 0 && selectedOrderIds.length === pendingOrders.length" :disabled="!pendingOrders.length" @change="selectedOrderIds = ($event.target as HTMLInputElement).checked ? pendingOrders.map(o=>o.id) : []" />
          全选待分配订单
        </label>
        <div v-if="pendingOrders.length" class="scroll-list">
          <label v-for="o in pendingOrders" :key="o.id" class="chk-item">
            <input type="checkbox" v-model="selectedOrderIds" :value="o.id" />
            <span class="status-dot" :style="{ background: statusColor(o.status) }" />
            #{{ o.id }} {{ o.customer?.name }}
            <span class="priority-tag" :class="priorityClass(o.priority)">{{ priorityLabel(o.priority) }}</span>
          </label>
        </div>
      </section>

      <section v-if="otherOrderStatusGroups.length" class="group">
        <details class="status-details">
          <summary class="status-summary"><span>其他状态订单</span><span class="status-count">{{ orders.length - pendingOrders.length }}</span></summary>
          <div v-for="group in otherOrderStatusGroups" :key="group.status" class="status-group">
            <div class="status-group-title"><span class="status-dot" :style="{ background: statusColor(group.status) }" />{{ group.label }}<span class="status-count">{{ group.orders.length }}</span></div>
            <div class="scroll-list status-scroll-list">
              <div v-for="o in group.orders" :key="o.id" class="chk-item readonly-item">
                <span class="status-dot" :style="{ background: statusColor(o.status) }" />
                #{{ o.id }} {{ o.customer?.name }}
              </div>
            </div>
          </div>
        </details>
      </section>

      <section class="group">
        <div class="group-title">空闲可用车辆 ({{ availableVehicles.length }})</div>
        <p v-if="!availableVehicles.length" class="empty-hint">没有空闲车辆。请先到“基础数据”添加车辆。</p>
        <div v-if="availableVehicles.length" class="scroll-list">
          <label v-for="v in availableVehicles" :key="v.id" class="chk-item">
            <input type="checkbox" v-model="selectedVehicleIds" :value="v.id" />
            <span class="status-dot vehicle-idle-dot" />
            #{{ v.id }} {{ v.plate }}
          </label>
        </div>
      </section>

      <section v-if="otherVehicleStatusGroups.length" class="group">
        <details class="status-details">
          <summary class="status-summary"><span>暂不可调度车辆</span><span class="status-count">{{ vehicles.length - availableVehicles.length }}</span></summary>
          <div v-for="group in otherVehicleStatusGroups" :key="group.status" class="status-group">
            <div class="status-group-title"><span class="status-dot" :class="`vehicle-${group.status.toLowerCase()}-dot`" />{{ group.label }}<span class="status-count">{{ group.vehicles.length }}</span></div>
            <div class="scroll-list status-scroll-list">
              <div v-for="v in group.vehicles" :key="v.id" class="chk-item readonly-item">
                <span class="status-dot" :class="`vehicle-${group.status.toLowerCase()}-dot`" />
                #{{ v.id }} {{ v.plate }}
              </div>
            </div>
          </div>
        </details>
      </section>

      <button class="btn primary" :disabled="optimizing" @click="runOptimize">
        {{ optimizing ? '计算中...' : optimizeButtonLabel }}
      </button>

      <div v-if="preview" class="result-box">
        <div class="result-title">配送方案预估</div>
        <div v-if="selectedEstimate" class="estimate-summary">
          <div class="estimate-primary"><small>参考配送成本</small><strong>¥{{ selectedEstimate.estimatedCost.toFixed(2) }}</strong></div>
          <div><small>预计最后一单送达</small><strong>{{ formatEstimatedTime(selectedEstimate.estimatedDeliveryMinutes) }}</strong></div>
          <div><small>最久车辆行程</small><strong>{{ formatDuration(selectedEstimate.estimatedRouteDurationMinutes) }}</strong></div>
          <div><small>预计超窗合计</small><strong :class="selectedEstimate.estimatedLateMinutes > 0 ? 'metric-warn-text' : ''">{{ Math.round(selectedEstimate.estimatedLateMinutes) }} 分钟</strong></div>
        </div>
        <p class="estimate-disclaimer">费用 = 总里程 × 每公里参考成本。时间按 08:00 发车、30 km/h 均速估算，并计入客户时间窗等待和服务时长；不含实时路况。超窗 = 预计送达晚于客户最晚要求送达时间的分钟数，仅供参考。</p>
        <div class="solutions" role="radiogroup" aria-label="可选配送方案">
          <div v-for="(s, index) in rankedSolutions" :key="s.id" class="solution-option" :class="{ selected: selectedSolution === s.id }">
            <label class="sol-item" :class="{ selected: selectedSolution === s.id }">
              <input type="radio" v-model="selectedSolution" :value="s.id" :disabled="!s.feasible" />
              <span class="solution-content">
                <span class="solution-heading"><strong>{{ s.id === recommendedSolutionId ? '推荐方案' : `备选方案 ${index + 1}` }}</strong><span class="badge" :class="{ bad: !s.feasible }">{{ s.feasible ? '可行' : '不可行' }}</span></span>
                <span v-if="s.feasible" class="solution-metrics"><span>¥{{ s.estimatedCost.toFixed(2) }}</span><span>送达 {{ formatEstimatedTime(s.estimatedDeliveryMinutes) }}</span><span>{{ (s.totalDistance / 1000).toFixed(1) }} km</span><span>{{ s.vehicleCount }} 辆车</span><span v-if="s.estimatedLateMinutes > 0" class="metric-warn">超窗 {{ Math.round(s.estimatedLateMinutes) }} 分钟</span></span>
                <span v-else class="solution-metrics">订单未全部覆盖，暂不估算费用和送达时间</span>
              </span>
            </label>
            <details v-if="s.feasible && s.routes.length" class="sequence-details" :open="selectedSolution === s.id">
              <summary>查看配送顺序 <span>{{ s.vehicleCount }} 辆车 · {{ s.routes.reduce((total, route) => total + route.stops.length, 0) }} 个停靠点</span></summary>
              <div v-for="route in s.routes" :key="route.vehicleId" class="sequence-route">
                <div class="sequence-route-heading"><strong>{{ getVehicleLabel(route.vehicleId) }}</strong><span>{{ route.stops.length }} 个停靠点</span></div>
                <ol class="sequence-list">
                  <li v-for="({ stop, sequence, order }) in getRouteStopDetails(route)" :key="`${route.vehicleId}-${stop.orderId}`">
                    <span class="sequence-number">{{ sequence }}</span>
                    <span class="sequence-stop-copy"><strong>订单 #{{ stop.orderId }} · {{ order?.customer?.name ?? '客户' }}</strong><small>{{ order?.customer?.address ?? '地址未提供' }}</small></span>
                  </li>
                </ol>
              </div>
            </details>
          </div>
        </div>

        <div v-if="selectedSolution" class="driver-assign">
          <div class="group-title mt">司机分配</div>
          <p v-if="!drivers.some(d => d.status === 'AVAILABLE')" class="empty-hint">当前没有可用司机，请先到“基础数据”添加司机。</p>
          <div v-for="(a, idx) in assignments" :key="a.vehicleId" class="assign-row">
            <span>车辆 #{{ a.vehicleId }}</span>
            <select v-model="assignments[idx].driverId" class="mini-select">
              <option :value="0" disabled>请选择司机</option>
              <option v-for="d in drivers.filter(x => x.id === a.driverId || (x.status === 'AVAILABLE' && !assignments.some(other => other.vehicleId !== a.vehicleId && other.driverId === x.id)))" :key="d.id" :value="d.id">
                {{ d.name }} ({{ DRIVER_STATUS_LABEL[d.status] ?? d.status }})
              </option>
            </select>
          </div>
        </div>

        <button class="btn success mt" :disabled="confirmLoading || !preview.previewId || !selectedSolution" @click="confirmSolution">
          {{ confirmLoading ? '提交中...' : '确认并生成调度任务' }}
        </button>
      </div>

      <button class="btn ghost mt" @click="async () => { await loadAll(); drawOrders(); drawTasks() }">刷新任务路线</button>
        </div>
      </aside>
      <div v-if="mapError" class="map-error">{{ mapError }}</div>
      <div class="legend">
        <div class="legend-group">
          <strong>订单</strong>
          <span><i class="dot" style="background:#8a97a6" />待分配</span>
          <span><i class="dot" style="background:#2e6fa3" />已分配</span>
          <span><i class="dot" style="background:#c07a1a" />配送中</span>
          <span><i class="dot" style="background:#2e8b57" />已送达</span>
          <span><i class="dot" style="background:#b23b32" />失败</span>
          <span><i class="dot" style="background:#5a6b7c" />已取消</span>
        </div>
        <div class="legend-group">
          <strong>任务路线</strong>
          <span><i class="line" style="background:#8a97a6" />已创建</span>
          <span><i class="line" style="background:#2e6fa3" />已分配</span>
          <span><i class="line" style="background:#c07a1a" />配送中</span>
          <span><i class="line" style="background:#2e8b57" />已完成</span>
          <span><i class="line" style="background:#5a6b7c" />已取消</span>
        </div>
        <div v-if="previewLegend.length" class="legend-group">
          <strong>预览路线</strong>
          <span v-for="route in previewLegend" :key="route.vehicleId">
            <i class="line dashed" :style="{ borderColor: route.color }" />车辆 #{{ route.vehicleId }} · {{ route.stopCount }} 站
          </span>
        </div>
      </div>
      <div v-if="toast" class="toast">{{ toast }}</div>
    </section>
  </div>
</template>

<style scoped>
.map-page { position: relative; height: calc(100vh - 108px); min-height: 500px; }
.panel {
  position: absolute; z-index: 20; width: 390px; min-width: 280px; max-width: calc(100% - 24px);
  max-height: calc(100% - 24px); min-height: 220px; display: flex; flex-direction: column;
  background: var(--c-card); border: 1px solid rgba(26, 54, 82, 0.14); border-radius: 12px;
  box-shadow: 0 12px 36px rgba(20, 46, 77, 0.22); overflow: hidden; resize: both;
}
.panel-header {
  min-height: 52px; display: flex; align-items: center; gap: 8px; flex: none; padding: 0 12px;
  background: var(--c-card); border-bottom: 1px solid var(--c-line); user-select: none; touch-action: none; cursor: grab;
}
.panel-header.is-dragging { cursor: grabbing; }
.panel-header h3 { flex: 1; min-width: 0; margin: 0; padding-left: 9px; border-left: 3px solid var(--c-accent); font-size: 18px; line-height: 1.3; font-weight: 750; letter-spacing: 0.01em; color: var(--c-primary-strong); }
.drag-grip { color: var(--c-text-3); font-size: 18px; line-height: 1; }
.panel-tools { display: flex; gap: 4px; }
.panel-tools button { width: 30px; height: 30px; display: grid; place-items: center; padding: 0; border: 1px solid var(--c-line); border-radius: 7px; background: var(--c-card); color: var(--c-text-2); font-size: 17px; cursor: pointer; }
.panel-tools button:hover:not(:disabled) { color: var(--c-primary-strong); border-color: var(--c-accent); background: var(--c-accent-soft); }
.panel-tools button:focus-visible { outline: 3px solid var(--c-accent-soft); outline-offset: 1px; }
.panel-tools button:disabled { opacity: 0.45; cursor: not-allowed; }
.panel-body { min-height: 0; flex: 1; overflow: auto; display: flex; flex-direction: column; gap: 14px; padding: 14px; scrollbar-gutter: stable; }
.panel.collapsed { min-height: 0; height: auto !important; resize: none; }
.panel.collapsed .panel-header { border-bottom: 0; }
.panel.collapsed .panel-tools button[aria-label="缩小面板"], .panel.collapsed .panel-tools button[aria-label="放大面板"] { display: none; }
.panel.dragging { transition: none; }
.panel-body::-webkit-scrollbar { width: 9px; }
.panel-body::-webkit-scrollbar-thumb { background: #b8c4cf; border: 2px solid var(--c-card); border-radius: 99px; }
.panel-body::-webkit-scrollbar-thumb:hover { background: #91a2b2; }
.panel .btn, .panel .result-box, .panel-body > .group { flex: none; }
.panel .panel-body .status-details { overflow: hidden; }
.panel button, .panel input, .panel select, .panel summary { touch-action: manipulation; }
.group-title { font-size: 12.5px; color: var(--c-text-2); margin-bottom: 8px; font-weight: 600; }
.mt { margin-top: 10px; }
.select {
  width: 100%; padding: 9px 11px; border: 1px solid var(--c-line); border-radius: 8px;
  font-size: 14px; color: var(--c-text); background: var(--c-card);
}
.select:focus { outline: none; border-color: var(--c-accent); box-shadow: 0 0 0 3px var(--c-accent-soft); }
.scroll-list { max-height: 150px; overflow-y: auto; border: 1px solid var(--c-line); border-radius: 8px; padding: 5px; }
.status-details { border: 1px solid var(--c-line); border-radius: 8px; background: var(--c-card); }
.status-summary { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 9px 10px; color: var(--c-text-2); font-size: 12.5px; font-weight: 600; cursor: pointer; list-style-position: inside; }
.status-summary:hover { color: var(--c-primary-strong); background: var(--c-accent-soft); border-radius: 8px; }
.status-count { margin-left: auto; padding: 1px 7px; border-radius: 999px; background: var(--c-neutral-soft); color: var(--c-text-3); font-size: 11px; font-variant-numeric: tabular-nums; }
.status-group { padding: 0 8px 8px; }
.status-group + .status-group { border-top: 1px solid var(--c-line); padding-top: 7px; }
.status-group-title { display: flex; align-items: center; gap: 7px; padding: 5px 3px; color: var(--c-text-2); font-size: 11.5px; font-weight: 600; }
.status-scroll-list { max-height: 110px; }
.readonly-item { cursor: default; }
.vehicle-idle-dot { background: #2e8b57; }
.vehicle-on_duty-dot { background: #c07a1a; }
.vehicle-maintenance-dot { background: #b23b32; }
.preference-list { display: flex; flex-direction: column; gap: 7px; }
.preference-card {
  width: 100%; min-height: 56px; display: flex; align-items: center; gap: 10px; position: relative;
  padding: 9px 11px; text-align: left; border: 1px solid var(--c-line); border-radius: 9px;
  background: var(--c-card); color: var(--c-text); cursor: pointer; transition: border-color 0.15s, background 0.15s, box-shadow 0.15s;
}
.preference-card:hover { border-color: var(--c-accent); background: #fbfdff; }
.preference-card:focus-visible { outline: 3px solid var(--c-accent-soft); outline-offset: 2px; }
.preference-card:disabled { opacity: 0.65; cursor: wait; }
.preference-card.active { border-color: var(--c-accent); background: var(--c-accent-soft); box-shadow: 0 0 0 1px var(--c-accent); }
.preference-icon { width: 30px; height: 30px; display: grid; place-items: center; flex: none; border-radius: 8px; background: #e8f2ea; color: #267447; font-size: 17px; font-weight: 700; }
.preference-icon.time { background: #e7f1f8; color: #23618a; }
.preference-icon.balance { background: #f4efe2; color: #8b6a18; }
.preference-copy { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
.preference-copy strong { font-size: 13px; }
.preference-copy small { color: var(--c-text-3); font-size: 11.5px; line-height: 1.35; }
.recommended-tag { margin-left: auto; align-self: flex-start; padding: 2px 6px; border-radius: 999px; background: #f4efe2; color: #7a5b11; font-size: 10.5px; }
.rate-control { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-top: 10px; color: var(--c-text-2); font-size: 12px; }
.rate-input-wrap { display: flex; align-items: center; gap: 5px; padding: 5px 8px; border: 1px solid var(--c-line); border-radius: 7px; background: var(--c-card); color: var(--c-text-3); }
.rate-input-wrap:focus-within { border-color: var(--c-accent); box-shadow: 0 0 0 2px var(--c-accent-soft); }
.rate-input-wrap input { width: 72px; border: 0; outline: 0; background: transparent; color: var(--c-text); font: inherit; font-variant-numeric: tabular-nums; }
.estimate-note { margin: 5px 0 0; color: var(--c-text-3); font-size: 11px; line-height: 1.4; }
.chk-item { display: flex; align-items: center; gap: 7px; padding: 5px 8px; font-size: 13px; cursor: pointer; border-radius: 6px; color: var(--c-text-2); }
.chk-item:hover { background: var(--c-accent-soft); }
.chk-item small { color: var(--c-text-3); }
.priority-tag { margin-left: auto; flex: none; padding: 2px 7px; border-radius: 5px; font-size: 10.5px; font-weight: 600; }
.priority-tag.normal { background: var(--c-neutral-soft); color: var(--c-text-2); }
.priority-tag.priority { background: #fff3d6; color: #8a5b00; }
.priority-tag.urgent { background: var(--c-danger-soft); color: var(--c-danger); }
.status-dot { width: 10px; height: 10px; border-radius: 50%; flex: none; }
.toggle { font-size: 12.5px; color: var(--c-text-2); display: flex; align-items: center; gap: 5px; }
.btn { width: 100%; padding: 11px 14px; border: none; border-radius: 8px; font-size: 14px; font-weight: 600; cursor: pointer; transition: background 0.15s; }
.btn:disabled { opacity: 0.5; cursor: not-allowed; }
.btn.primary { background: var(--c-primary); color: #fff; }
.btn.primary:hover:not(:disabled) { background: var(--c-primary-strong); }
.btn.success { background: var(--c-success); color: #fff; }
.btn.success:hover:not(:disabled) { background: #257247; }
.btn.ghost { background: var(--c-neutral-soft); color: var(--c-text-2); }
.btn.ghost:hover { background: #e2e8ee; }
.result-box { background: #f8fafc; border: 1px solid var(--c-line); border-radius: 10px; padding: 12px; }
.result-title { font-weight: 600; color: var(--c-primary-strong); margin-bottom: 10px; font-size: 13.5px; }
.solutions { display: flex; flex-direction: column; gap: 8px; }
.solution-option { min-width: 0; padding: 6px; border: 1px solid var(--c-line); border-radius: 9px; background: var(--c-card); }
.solution-option .sol-item { border: 0; padding: 5px; background: transparent; }
.solution-option.selected { border-color: var(--c-accent); box-shadow: 0 0 0 1px var(--c-accent); }
.estimate-summary { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; padding: 10px; border-radius: 8px; background: var(--c-card); border: 1px solid var(--c-line); }
.estimate-summary > div { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.estimate-summary small { color: var(--c-text-3); font-size: 10.5px; }
.estimate-summary strong { color: var(--c-primary-strong); font-size: 14px; font-variant-numeric: tabular-nums; }
.estimate-summary .estimate-primary strong { color: var(--c-success); font-size: 18px; }
.estimate-disclaimer { margin: 8px 0; color: var(--c-text-3); font-size: 10.5px; line-height: 1.5; }
.sol-item { display: flex; align-items: flex-start; gap: 8px; font-size: 13px; padding: 9px; border-radius: 7px; cursor: pointer; }
.solution-content { display: flex; flex: 1; flex-direction: column; gap: 7px; min-width: 0; }
.solution-heading, .solution-metrics { display: flex; align-items: center; flex-wrap: wrap; gap: 6px 10px; }
.solution-heading strong { color: var(--c-primary-strong); }
.solution-metrics { color: var(--c-text-2); font-size: 11.5px; font-variant-numeric: tabular-nums; }
.solution-metrics span:first-child { color: var(--c-success); font-weight: 700; }
.solution-metrics .metric-warn { color: #c0392b; font-weight: 600; }
.estimate-summary .metric-warn-text { color: #c0392b; }
.sequence-details { margin: 2px 5px 4px 28px; border-top: 1px dashed var(--c-line); color: var(--c-text-2); }
.sequence-details summary { display: flex; justify-content: space-between; gap: 8px; padding: 8px 2px 5px; cursor: pointer; color: var(--c-primary); font-size: 11.5px; font-weight: 600; }
.sequence-details summary span, .sequence-route-heading span { color: var(--c-text-3); font-size: 10.5px; font-weight: 400; }
.sequence-route { margin: 4px 0 8px; padding: 7px 8px; border-radius: 7px; background: var(--c-neutral-soft); }
.sequence-route-heading { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 6px; font-size: 11.5px; color: var(--c-primary-strong); }
.sequence-list { display: flex; flex-direction: column; gap: 5px; margin: 0; padding: 0; list-style: none; }
.sequence-list li { display: flex; align-items: flex-start; gap: 7px; min-width: 0; }
.sequence-number { display: grid; width: 19px; height: 19px; flex: none; place-items: center; border-radius: 50%; background: var(--c-primary); color: #fff; font-size: 10px; font-weight: 700; }
.sequence-stop-copy { display: flex; min-width: 0; flex-direction: column; gap: 1px; }
.sequence-stop-copy strong { overflow: hidden; color: var(--c-text); font-size: 11px; font-weight: 600; text-overflow: ellipsis; white-space: nowrap; }
.sequence-stop-copy small { overflow: hidden; color: var(--c-text-3); font-size: 10px; text-overflow: ellipsis; white-space: nowrap; }
.badge { padding: 1px 8px; border-radius: 999px; font-size: 11.5px; background: var(--c-success); color: #fff; }
.badge.bad { background: var(--c-warn); }
.dist { margin-left: auto; color: var(--c-text-2); font-size: 12px; font-variant-numeric: tabular-nums; }
.driver-assign { border-top: 1px dashed var(--c-line); padding-top: 10px; }
.assign-row { display: flex; align-items: center; gap: 8px; font-size: 12.5px; margin-bottom: 5px; color: var(--c-text-2); }
.assign-row select, .mini-select { flex: 1; padding: 6px 8px; border-radius: 6px; border: 1px solid var(--c-line); font-size: 13px; }

.map-area { position: absolute; inset: 0; border-radius: var(--radius); overflow: hidden; box-shadow: var(--shadow); }
.map { width: 100%; height: 100%; }
.map-error { position: absolute; top: 12px; left: 12px; right: 12px; padding: 12px 16px; border-radius: 8px; background: var(--c-warn-soft); color: #7a4b00; font-size: 13.5px; z-index: 2; }
.legend {
  position: absolute; bottom: 14px; left: 14px;
  background: rgba(255, 255, 255, 0.95); padding: 12px 16px; border-radius: 8px;
  box-shadow: var(--shadow); font-size: 12.5px;
  display: flex; flex-direction: column; gap: 8px; max-width: 480px;
}
.legend-group { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; }
.legend-group strong { color: var(--c-primary-strong); font-size: 12px; flex: none; }
.legend span { display: inline-flex; align-items: center; gap: 5px; color: var(--c-text-2); }
.legend i.dot { width: 10px; height: 10px; border-radius: 50%; display: inline-block; }
.legend i.line { width: 16px; height: 3px; border-radius: 2px; display: inline-block; }
.legend i.line.dashed { height: 0; background: none !important; border-top: 3px dashed; border-radius: 0; }
.toast { position: absolute; top: 14px; left: 50%; transform: translateX(-50%); background: rgba(20, 46, 77, 0.88); color: #fff; padding: 9px 18px; border-radius: 999px; font-size: 13.5px; z-index: 1000; }
.empty-hint { margin: 4px 0; color: var(--c-warn); font-size: 12.5px; line-height: 1.5; }
@media (max-width: 900px) { .map-page { height: 60vh; min-height: 420px; } .panel { width: min(390px, calc(100% - 24px)); } }
@media (max-width: 480px) { .estimate-summary { grid-template-columns: 1fr; } .solution-metrics { gap: 5px 8px; } }
</style>
