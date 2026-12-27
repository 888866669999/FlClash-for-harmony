import { Lease } from '../service/TunnelCoordinator';
import { ServiceClient } from './ServiceClient';

export class NetworkMonitor {
  constructor(_client: ServiceClient, _lease: Lease) {}

  start(): Promise<void> {
    return Promise.reject(new Error('Service lab disabled'));
  }

  close(): Promise<void> {
    return Promise.resolve();
  }
}
