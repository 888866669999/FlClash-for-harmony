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

function isTrial(code: number): boolean {
  return code === Signal.RunTrial || code === Signal.TrialPassed || code === Signal.TrialFailed;
}

export function trialRevision(raw: string | undefined): number {
  if (typeof raw !== 'string' || !raw.length || raw.length > 10) {
    return 0;
  }
  const value = Number(raw);
  return Number.isInteger(value) && value > 0 && value <= 4294967295 && String(value) === raw ? value : 0;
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

  async listen(receive: (code: number, challenge: string, revision: number) => void): Promise<void> {
    try {
      await events.subscribeToEvent(this.subscriber, (event: events.CommonEventData) => {
        // The system filters the publisher at subscription. API 26 may omit its name on delivery.
        const publisher = event.bundleName;
        if (this.closed || event.event !== this.name || event.data !== this.request ||
          (publisher !== undefined && publisher !== '' && publisher !== this.bundle)) {
          return;
        }
        const challenge = event.parameters?.['challenge'] as string | undefined;
        const code = event.code ?? 0;
        const revision = isTrial(code) ? trialRevision(event.parameters?.['revision'] as string | undefined) : 0;
        if (typeof challenge === 'string' && challenge.length === 36 && (!isTrial(code) || revision !== 0)) {
          receive(code, challenge, revision);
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

  send(code: Signal, challenge: string, revision: number = 0): Promise<void> {
    const parameters: Record<string, string> = { 'challenge': challenge };
    if (isTrial(code)) {
      if (!trialRevision(String(revision))) {
        return Promise.reject(new Error('Invalid trial revision'));
      }
      parameters['revision'] = String(revision);
    }
    const options: events.CommonEventPublishData = {
      bundleName: this.bundle, data: this.request, code, parameters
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
