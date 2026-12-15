require('dotenv').config();

const { PrismaClient } = require('@prisma/client');

const prisma = new PrismaClient();

// Additional order/vehicle data for comparing economy, fast, and balanced routing.
// Distinct names and credentials keep this seed additive and safe to rerun.
const customers = [
  {
    name: '偏好演示·临平急送客户',
    phone: '13900003001',
    address: '杭州市临平区星桥街道',
    lng: 120.263,
    lat: 30.425,
    weight: 105,
    volume: 0.95,
    priority: 2,
    deliveryWindowStart: 535,
    deliveryWindowEnd: 590,
  },
  {
    name: '偏好演示·钱塘急送客户',
    phone: '13900003002',
    address: '杭州市钱塘区义蓬街道',
    lng: 120.455,
    lat: 30.316,
    weight: 95,
    volume: 0.82,
    priority: 2,
    deliveryWindowStart: 545,
    deliveryWindowEnd: 600,
  },
  {
    name: '偏好演示·余杭急送客户',
    phone: '13900003003',
    address: '杭州市余杭区良渚街道',
    lng: 120.058,
    lat: 30.386,
    weight: 110,
    volume: 0.98,
    priority: 2,
    deliveryWindowStart: 540,
    deliveryWindowEnd: 600,
  },
  {
    name: '偏好演示·萧山急送客户',
    phone: '13900003004',
    address: '杭州市萧山区义桥镇',
    lng: 120.151,
    lat: 30.103,
    weight: 100,
    volume: 0.9,
    priority: 2,
    deliveryWindowStart: 550,
    deliveryWindowEnd: 610,
  },
  {
    name: '偏好演示·滨江普通客户',
    phone: '13900003005',
    address: '杭州市滨江区浦沿街道',
    lng: 120.139,
    lat: 30.159,
    weight: 90,
    volume: 0.78,
    priority: 1,
    deliveryWindowStart: 570,
    deliveryWindowEnd: 720,
  },
  {
    name: '偏好演示·拱墅普通客户',
    phone: '13900003006',
    address: '杭州市拱墅区半山街道',
    lng: 120.185,
    lat: 30.358,
    weight: 95,
    volume: 0.8,
    priority: 1,
    deliveryWindowStart: 585,
    deliveryWindowEnd: 750,
  },
  {
    name: '偏好演示·西湖普通客户',
    phone: '13900003007',
    address: '杭州市西湖区留下街道',
    lng: 120.071,
    lat: 30.236,
    weight: 85,
    volume: 0.72,
    priority: 0,
    deliveryWindowStart: 600,
    deliveryWindowEnd: 780,
  },
  {
    name: '偏好演示·上城普通客户',
    phone: '13900003008',
    address: '杭州市上城区九堡街道',
    lng: 120.253,
    lat: 30.303,
    weight: 100,
    volume: 0.86,
    priority: 1,
    deliveryWindowStart: 600,
    deliveryWindowEnd: 780,
  },
];

const vehicles = [
  {
    plate: '浙A·偏好演示01',
    capacityW: 260,
    capacityV: 4.5,
    driver: {
      name: '偏好演示司机周师傅',
      phone: '13800003001',
      license: 'DEMO-PREFERENCE-DRIVER-001',
    },
  },
  {
    plate: '浙A·偏好演示02',
    capacityW: 320,
    capacityV: 5.5,
    driver: {
      name: '偏好演示司机吴师傅',
      phone: '13800003002',
      license: 'DEMO-PREFERENCE-DRIVER-002',
    },
  },
];

async function main() {
  const result = await prisma.$transaction(async (tx) => {
    let customersAdded = 0;
    let ordersAdded = 0;
    let vehiclesAdded = 0;
    let driversAdded = 0;

    for (const spec of customers) {
      let customer = await tx.customer.findFirst({
        where: { phone: spec.phone },
        include: { orders: true },
      });
      if (!customer) {
        const { weight, volume, priority, deliveryWindowStart, deliveryWindowEnd, ...customerData } = spec;
        customer = await tx.customer.create({
          data: {
            ...customerData,
            timeWindowStart: 480,
            timeWindowEnd: 1080,
            serviceTime: 10,
          },
          include: { orders: true },
        });
        customersAdded++;
      }

      if (customer.orders.length === 0) {
        await tx.order.create({
          data: {
            customerId: customer.id,
            weight: spec.weight,
            volume: spec.volume,
            priority: spec.priority,
            deliveryWindowStart: spec.deliveryWindowStart,
            deliveryWindowEnd: spec.deliveryWindowEnd,
            status: 'PENDING',
          },
        });
        ordersAdded++;
      }
    }

    for (const spec of vehicles) {
      const existingVehicle = await tx.vehicle.findUnique({
        where: { plate: spec.plate },
      });
      if (!existingVehicle) {
        await tx.vehicle.create({
          data: {
            plate: spec.plate,
            capacityW: spec.capacityW,
            capacityV: spec.capacityV,
            status: 'IDLE',
          },
        });
        vehiclesAdded++;
      }

      const existingDriver = await tx.driver.findUnique({
        where: { license: spec.driver.license },
      });
      if (!existingDriver) {
        await tx.driver.create({ data: spec.driver });
        driversAdded++;
      }
    }

    const [pendingOrders, idleVehicles, availableDrivers] = await Promise.all([
      tx.order.count({ where: { status: 'PENDING' } }),
      tx.vehicle.count({ where: { status: 'IDLE' } }),
      tx.driver.count({ where: { status: 'AVAILABLE' } }),
    ]);

    return {
      added: { customersAdded, ordersAdded, vehiclesAdded, driversAdded },
      availableNow: { pendingOrders, idleVehicles, availableDrivers },
    };
  });

  console.log('偏好对比演示数据导入完成：');
  console.log(JSON.stringify(result, null, 2));
}

main()
  .catch((error) => {
    console.error('偏好对比演示数据导入失败：', error.message);
    process.exitCode = 1;
  })
  .finally(async () => prisma.$disconnect());
