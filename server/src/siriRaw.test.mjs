import test from 'node:test';
import assert from 'node:assert/strict';
import { rawSnapshotTime, vehicleFromVisit } from './siriRaw.js';

// A real MonitoredStopVisit from the 2026-11-30 18:27 UTC snapshot.
const visit = {
  RecordedAtTime: '2026-11-30T20:27:06+02:00',
  MonitoredVehicleJourney: {
    LineRef: '11440',
    FramedVehicleJourneyRef: { DataFrameRef: '2026-11-30', DatedVehicleJourneyRef: '0' },
    OperatorRef: '18',
    OriginAimedDepartureTime: '2026-11-30T20:05:00+02:00',
    VehicleLocation: { Longitude: '34.913806', Latitude: '32.260345' },
    Bearing: '6',
    Velocity: '25',
    VehicleRef: '30443003',
    MonitoredCall: { StopPointRef: '30442', Order: '11', DistanceFromStop: '9575' },
  },
};

test('raw snapshot id is a UTC minute', () => {
  assert.equal(rawSnapshotTime('2026/11/30/18/27'), Date.UTC(2026, 10, 30, 18, 27));
  assert.ok(Number.isNaN(rawSnapshotTime('nope')));
});

test('a SIRI visit becomes the same vehicle shape as a Stride row', () => {
  const v = vehicleFromVisit(visit, (ref) => (ref === '11440' ? '29' : undefined));
  assert.deepEqual(v, {
    vehicleId: '30443003',
    routeId: '11440',
    lineName: '29',
    operatorRef: '18',
    lat: 32.260345,
    lon: 34.913806,
    bearing: 6,
    speed: 25,
    timestamp: Date.parse('2026-11-30T18:27:06Z'),
    startAt: Date.parse('2026-11-30T18:05:00Z'),
    // MOT's DistanceFromStop is metres from the journey start.
    distM: 9575,
  });
});

test('visits without a usable position are skipped', () => {
  const noLoc = { ...visit, MonitoredVehicleJourney: { ...visit.MonitoredVehicleJourney, VehicleLocation: undefined } };
  assert.equal(vehicleFromVisit(noLoc, () => undefined), null);
  const zero = {
    ...visit,
    MonitoredVehicleJourney: { ...visit.MonitoredVehicleJourney, VehicleLocation: { Latitude: '0', Longitude: '0' } },
  };
  assert.equal(vehicleFromVisit(zero, () => undefined), null);
});
