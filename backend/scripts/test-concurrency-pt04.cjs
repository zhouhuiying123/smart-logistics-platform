require('dotenv').config();

const assert = require('node:assert/strict');
const { PrismaClient } = require('@prisma/client');

const prisma = new PrismaClient();

const API_BASE = process.env.API_BASE ?? 'http://localhost:3000';
const CONCURRENCY = Number(process.env.PT04_CONCURRENCY ?? 5);
const TEMP_PHONE = '13900009904';
const TEMP_NAME = 'PT-04并发验证客户';
const ACTIVE = ['ASSIGNED', 'STARTED'];

async function call(method, route, body) {
  let response;
  try {
    response = await fetch(API_BASE + route, {
      method,
      headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(15000),
    });
  } catch (error) {
    throw new Error(`无法访问 ${API_BASE}${route}，请确认后端已启动：${error.message}`);
  }
  const text = await response.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
  }
  return { status: response.status, data };
}

function codesOf(results) {
  return results.map((item) => (item.status === 'fulfilled' ? item.value.status : 'NETWORK_ERROR'));
}

function elapsedMsSince(start) {
  return Number(process.hrtime.bigint() - start) / 1e6;
}

async function pickResources() {
  const vehicles = await prisma.vehicle.findMany({
    where: { status: 'IDLE' },
    orderBy: { id: 'asc' },
  });
  const drivers = await prisma.driver.findMany({
    where: { status: 'AVAILABLE' },
    orderBy: { id: 'asc' },
  });
  for (const vehicle of vehicles) {
    const vehicleBusy = await prisma.dispatchTask.count({
      where: { vehicleId: vehicle.id, status: { in: ACTIVE } },
    });
    if (vehicleBusy) continue;
    for (const driver of drivers) {
      const driverBusy = await prisma.dispatchTask.count({
        where: { driverId: driver.id, status: { in: ACTIVE } },
      });
      if (!driverBusy) return { vehicle, driver };
    }
  }
  return null;
}

async function purgeStale() {
  const customers = await prisma.customer.findMany({ where: { phone: TEMP_PHONE } });
  for (const customer of customers) {
    const orders = await prisma.order.findMany({ where: { customerId: customer.id } });
    const orderIds = orders.map((order) => order.id);
    if (orderIds.length) {
      const stops = await prisma.dispatchStop.findMany({
        where: { orderId: { in: orderIds } },
      });
      const taskIds = [...new Set(stops.map((stop) => stop.taskId))];
      if (taskIds.length) {
        const tasks = await prisma.dispatchTask.findMany({ where: { id: { in: taskIds } } });
        for (const task of tasks) {
          if (ACTIVE.includes(task.status)) {
            await call('PATCH', `/dispatch-tasks/${task.id}`, { status: 'CANCELLED' }).catch(
              () => undefined,
            );
          }
        }
        await prisma.dispatchTask.deleteMany({ where: { id: { in: taskIds } } });
      }
      await prisma.order.deleteMany({ where: { id: { in: orderIds } } });
    }
    await prisma.customer.delete({ where: { id: customer.id } });
  }
}

async function cleanup(context) {
  const notes = [];
  const tasks = await prisma.dispatchTask.findMany({ where: { id: { in: context.taskIds } } });
  for (const task of tasks) {
    if (ACTIVE.includes(task.status)) {
      const res = await call('PATCH', `/dispatch-tasks/${task.id}`, { status: 'CANCELLED' }).catch(
        (error) => ({ status: 'NETWORK_ERROR', data: error.message }),
      );
      if (res.status !== 200) notes.push(`任务 ${task.id} 取消返回 ${res.status}`);
    }
  }
  await prisma.dispatchTask.deleteMany({ where: { id: { in: context.taskIds } } });
  await prisma.order.deleteMany({ where: { id: { in: context.orderIds } } });
  await prisma.customer.delete({ where: { id: context.customerId } }).catch(() => undefined);

  const vehicle = await prisma.vehicle.findUnique({ where: { id: context.vehicleId } });
  const driver = await prisma.driver.findUnique({ where: { id: context.driverId } });
  const active = await prisma.dispatchTask.count({
    where: {
      status: { in: ACTIVE },
      OR: [{ vehicleId: context.vehicleId }, { driverId: context.driverId }],
    },
  });
  if (active === 0 && vehicle?.status === 'ON_DUTY') {
    await prisma.vehicle.update({ where: { id: context.vehicleId }, data: { status: 'IDLE' } });
    notes.push('车辆状态已复位为 IDLE');
  }
  if (active === 0 && driver?.status === 'ON_DUTY') {
    await prisma.driver.update({ where: { id: context.driverId }, data: { status: 'AVAILABLE' } });
    notes.push('司机状态已复位为 AVAILABLE');
  }
  return { activeTasksLeft: active, notes };
}

async function main() {
  const probe = await call('GET', '/vehicles');
  assert.equal(probe.status, 200, `后端未就绪（${probe.status}）：${JSON.stringify(probe.data)}`);

  await purgeStale();

  const resources = await pickResources();
  assert.ok(resources, '缺少可用资源：需要至少 1 辆 IDLE 车辆与 1 名 AVAILABLE 司机');
  const { vehicle, driver } = resources;

  const customer = await prisma.customer.create({
    data: {
      name: TEMP_NAME,
      phone: TEMP_PHONE,
      address: '杭州市余杭区 PT-04 并发验证点',
      lng: 120.12,
      lat: 30.32,
      timeWindowStart: 480,
      timeWindowEnd: 1080,
      serviceTime: 5,
    },
  });

  const orders = [];
  for (let i = 0; i < CONCURRENCY; i++) {
    orders.push(
      await prisma.order.create({
        data: {
          customerId: customer.id,
          weight: 20,
          volume: 0.2,
          priority: 0,
          deliveryWindowStart: 540,
          deliveryWindowEnd: 720,
          status: 'PENDING',
        },
      }),
    );
  }

  const context = {
    taskIds: [],
    orderIds: orders.map((order) => order.id),
    customerId: customer.id,
    vehicleId: vehicle.id,
    driverId: driver.id,
  };

  let report = null;
  try {
    const created = [];
    for (let i = 0; i < CONCURRENCY; i++) {
      const res = await call('POST', '/dispatch-tasks', {
        vehicleId: vehicle.id,
        driverId: driver.id,
      });
      assert.equal(res.status, 201, `创建任务失败：${JSON.stringify(res.data)}`);
      created.push(res.data);
    }
    context.taskIds = created.map((task) => task.id);

    await prisma.dispatchStop.createMany({
      data: created.map((task, index) => ({
        taskId: task.id,
        orderId: orders[index].id,
        seq: 1,
        lng: 120.12 + index * 0.001,
        lat: 30.32 + index * 0.001,
      })),
    });

    console.log(`[场景 A] ${CONCURRENCY} 个任务并发抢占车辆 ${vehicle.id} / 司机 ${driver.id}`);
    const assignStart = process.hrtime.bigint();
    const assignResults = await Promise.allSettled(
      context.taskIds.map((id) => call('PATCH', `/dispatch-tasks/${id}`, { status: 'ASSIGNED' })),
    );
    const assignElapsed = elapsedMsSince(assignStart);
    const assignCodes = codesOf(assignResults);
    const assignSuccess = assignCodes.filter((code) => code === 200).length;
    const assignConflict = assignCodes.filter((code) => code === 409).length;
    assert.equal(
      assignSuccess,
      1,
      `并发抢占应只有 1 个成功，实际 ${assignSuccess}：${JSON.stringify(assignCodes)}`,
    );
    assert.equal(
      assignConflict,
      CONCURRENCY - 1,
      `其余请求应全部返回 409，实际 ${assignConflict}：${JSON.stringify(assignCodes)}`,
    );

    const winnerId = context.taskIds[assignCodes.indexOf(200)];
    const winnerTask = await prisma.dispatchTask.findUnique({
      where: { id: winnerId },
      include: { stops: true },
    });
    assert.equal(winnerTask.status, 'ASSIGNED');
    const vehicleAfter = await prisma.vehicle.findUnique({ where: { id: vehicle.id } });
    const driverAfter = await prisma.driver.findUnique({ where: { id: driver.id } });
    assert.equal(vehicleAfter.status, 'ON_DUTY');
    assert.equal(driverAfter.status, 'ON_DUTY');
    const activeAfterAssign = await prisma.dispatchTask.count({
      where: {
        status: { in: ACTIVE },
        OR: [{ vehicleId: vehicle.id }, { driverId: driver.id }],
      },
    });
    assert.equal(activeAfterAssign, 1, `活动任务应恰好 1 个，实际 ${activeAfterAssign}`);

    const winnerOrderIds = winnerTask.stops.map((stop) => stop.orderId);
    const winnerOrders = await prisma.order.findMany({ where: { id: { in: winnerOrderIds } } });
    assert.ok(
      winnerOrders.every((order) => order.status === 'ASSIGNED'),
      '中标任务关联订单应为 ASSIGNED',
    );
    const loserTaskIds = context.taskIds.filter((id) => id !== winnerId);
    const loserTasks = await prisma.dispatchTask.findMany({ where: { id: { in: loserTaskIds } } });
    assert.ok(
      loserTasks.every((task) => task.status === 'CREATED'),
      '落败任务应保持 CREATED',
    );
    const loserOrderIds = context.orderIds.filter((id) => !winnerOrderIds.includes(id));
    const loserOrders = await prisma.order.findMany({ where: { id: { in: loserOrderIds } } });
    assert.ok(
      loserOrders.every((order) => order.status === 'PENDING'),
      '落败任务关联订单应保持 PENDING',
    );

    console.log(`[场景 B] 同一任务 ${winnerId} 并发重复提交 STARTED`);
    const startStart = process.hrtime.bigint();
    const startResults = await Promise.allSettled(
      Array.from({ length: CONCURRENCY }, () =>
        call('PATCH', `/dispatch-tasks/${winnerId}`, { status: 'STARTED' }),
      ),
    );
    const startElapsed = elapsedMsSince(startStart);
    const startCodes = codesOf(startResults);
    const startSuccess = startCodes.filter((code) => code === 200).length;
    const startRejected = startCodes.filter(
      (code) => typeof code === 'number' && code >= 400 && code < 500,
    ).length;
    const startServerError = startCodes.filter(
      (code) => code === 'NETWORK_ERROR' || (typeof code === 'number' && code >= 500),
    );
    assert.ok(
      startSuccess >= 1,
      `至少应有 1 个请求成功，实际 ${startSuccess}：${JSON.stringify(startCodes)}`,
    );
    assert.equal(
      startSuccess + startRejected,
      CONCURRENCY,
      `出现非预期状态码：${JSON.stringify(startCodes)}`,
    );
    assert.equal(startServerError.length, 0, `不应出现 5xx 或网络错误：${JSON.stringify(startServerError)}`);

    const startedTask = await prisma.dispatchTask.findUnique({
      where: { id: winnerId },
      include: { stops: true },
    });
    assert.equal(startedTask.status, 'STARTED');
    assert.ok(startedTask.startTime instanceof Date, 'STARTED 应自动记录 startTime');
    const startedOrders = await prisma.order.findMany({
      where: { id: { in: startedTask.stops.map((stop) => stop.orderId) } },
    });
    assert.ok(
      startedOrders.every((order) => order.status === 'IN_TRANSIT'),
      'STARTED 后订单应为 IN_TRANSIT',
    );
    const activeAfterStart = await prisma.dispatchTask.count({
      where: {
        status: { in: ACTIVE },
        OR: [{ vehicleId: vehicle.id }, { driverId: driver.id }],
      },
    });
    assert.equal(activeAfterStart, 1, `STARTED 后活动任务应仍为 1 个，实际 ${activeAfterStart}`);

    report = {
      apiBase: API_BASE,
      concurrency: CONCURRENCY,
      resources: { vehicleId: vehicle.id, driverId: driver.id },
      createAllSucceeded: created.length,
      assignRace: {
        codes: assignCodes,
        success: assignSuccess,
        conflict: assignConflict,
        elapsedMs: Number(assignElapsed.toFixed(1)),
      },
      startRace: {
        codes: startCodes,
        success: startSuccess,
        rejected: startRejected,
        elapsedMs: Number(startElapsed.toFixed(1)),
      },
      invariants: {
        winnerTaskId: winnerId,
        winnerStatus: startedTask.status,
        vehicleStatus: (await prisma.vehicle.findUnique({ where: { id: vehicle.id } })).status,
        driverStatus: (await prisma.driver.findUnique({ where: { id: driver.id } })).status,
        activeTasks: activeAfterStart,
        loserTasksUntouched: true,
        loserOrdersUntouched: true,
      },
    };
  } finally {
    const cleanupResult = await cleanup(context);
    if (report) {
      report.cleanup = cleanupResult;
      console.log(JSON.stringify(report, null, 2));
      assert.equal(cleanupResult.activeTasksLeft, 0, '清理后不应残留活动任务');
      console.log('PT-04 通过：并发抢占仅 1 个成功、其余 409，无脏数据，现场已清理');
    } else {
      console.log(`清理结果：${JSON.stringify(cleanupResult)}`);
    }
  }
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());