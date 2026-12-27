import { connection } from '@kit.NetworkKit';
import bridge from 'libflclash_bridge.so';

export interface NetworkSnapshot {
  netId: number;
  name: string;
  servers: string[];
}

function serversOf(dnses: connection.NetAddress[]): string[] {
  if (!Array.isArray(dnses)) {
    throw new Error('Missing DNS list');
  }
  const result: string[] = [];
  for (const dns of dnses) {
    const address = bridge.dnsAddress(dns.address, dns.family ?? 0, dns.port ?? 0);
    if (!address) {
      throw new Error('Invalid DNS address');
    }
    if (!result.includes(address)) {
      if (result.length === 16) {
        throw new Error('Too many DNS addresses');
      }
      result.push(address);
    }
  }
  return result;
}

export async function readNetwork(current: () => boolean): Promise<NetworkSnapshot | undefined> {
  try {
    const network = await connection.getDefaultNet();
    const id = network.netId;
    if (!current() || !Number.isSafeInteger(id) || (id !== 0 && id < 100)) {
      return undefined;
    }
    let name = '';
    let servers: string[] = [];
    if (id !== 0) {
      const capabilities = await connection.getNetCapabilities(network);
      const caps = capabilities.networkCap;
      const bearers = capabilities.bearerTypes;
      if (!current() || !caps?.includes(connection.NetCap.NET_CAPABILITY_INTERNET) ||
        !caps.includes(connection.NetCap.NET_CAPABILITY_NOT_VPN) || !bearers?.length ||
        bearers.includes(connection.NetBearType.BEARER_VPN)) {
        return undefined;
      }
      const properties = await connection.getConnectionProperties(network);
      name = properties.interfaceName;
      if (!current() || !name || !name.trim()) {
        return undefined;
      }
      servers = serversOf(properties.dnses);
    }
    if ((await connection.getDefaultNet()).netId !== id || !current()) {
      return undefined;
    }
    return { netId: id, name, servers };
  } catch {
    return undefined;
  }
}
