import { commonEventManager as events } from '@kit.BasicServicesKit';
import { hilog } from '@kit.PerformanceAnalysisKit';

export const EXTENSION = 'CoreVpnExtensionAbility';

export enum Signal {
  Ready = 1,
  Run,
  Passed,
  Failed,
  RunTunnel,
  TunnelPassed,
  TunnelFailed,
  CancelTunnel,
  TunnelStopFailed,
  PrepareService,
  ServiceReady,
  ServiceUnavailable,
  RunTrial,
  TrialPassed,
  TrialFailed
}

export class ProbeChannel {
  private readonly bundle: string;
  private readonly request: string;
  private readonly name: string;
  private readonly subscriber: events.CommonEventSubscriber;
  private closed: boolean = false;
  private subscribed: boolean = false;

  constructor(bundle: string, request: string) {
    if (!bundle) {
      throw new Error('Missing app bundle for probe events');
    }
    this.bundle = bundle;
    this.request = request;
    this.name = bundle + '.CORE_PROBE';
    this.subscriber = events.createSubscriberSync({ events: [this.name], publisherBundleName: bundle });
  }

  async listen(receive: (code: number, challenge: string) => void): Promise<void> {
    try {
      await events.subscribeToEvent(this.subscriber, (event: events.CommonEventData) => {
        // The system filters the publisher at subscription. API 26 may omit its name on delivery.
        const publisher = event.bundleName;
        if (this.closed || event.event !== this.name || event.data !== this.request ||
          (publisher !== undefined && publisher !== '' && publisher !== this.bundle)) {
          return;
        }
        const challenge = event.parameters?.['challenge'] as string | undefined;
        if (typeof challenge === 'string' && challenge.length === 36) {
          receive(event.code ?? 0, challenge);
        }
      });
    } catch {
      throw new Error('Could not subscribe to probe events');
    }
    this.subscribed = true;
    if (this.closed) {
      this.close();
    }
  }

  send(code: Signal, challenge: string): Promise<void> {
    const options: events.CommonEventPublishData = {
      bundleName: this.bundle, data: this.request, code, parameters: { challenge }
    };
    return new Promise<void>((resolve, reject) => {
      if (this.closed) {
        reject(new Error('Probe closed'));
        return;
      }
      events.publish(this.name, options, (error) => {
        if (error) {
          hilog.warn(0, 'CoreProbe', 'channel.rejected %{public}d', code);
          reject(error);
        } else {
          hilog.info(0, 'CoreProbe', 'channel.sent %{public}d', code);
          resolve();
        }
      });
    });
  }

  close(): void {
    this.closed = true;
    if (this.subscribed) {
      this.subscribed = false;
      try {
        events.unsubscribe(this.subscriber);
      } catch {
        hilog.warn(0, 'CoreProbe', 'Could not unsubscribe from probe events');
      }
    }
  }
}
