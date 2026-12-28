import { vpnExtension } from '@kit.NetworkKit';

export function probeConfig(bundle: string, id: string): vpnExtension.VpnConfig {
  return {
    vpnId: id, trustedApplications: [bundle], mtu: 1400, isBlocking: false,
    isIPv4Accepted: true, isIPv6Accepted: false, dnsAddresses: [],
    addresses: [{ address: { address: '192.0.2.1', family: 1 }, prefixLength: 30 }],
    routes: [{
      interface: '', destination: { address: { address: '192.0.2.2', family: 1 }, prefixLength: 32 },
      gateway: { address: '0.0.0.0', family: 1 }, hasGateway: false, isDefaultRoute: false
    }]
  };
}
