import { Service } from '@angular/core';

import { TRPCService } from '../../services/api/trpc-service';

@Service()
export class ConnectAiService extends TRPCService {
  public getRequest(id: string): Promise<{ clientName: string; returnHost: string }> {
    return this.api.aiConnector.getRequest.query(id);
  }

  public approve(id: string): Promise<{ redirectTo: string }> {
    return this.api.aiConnector.approve.mutate(id);
  }

  public decline(id: string): Promise<{ redirectTo: string }> {
    return this.api.aiConnector.decline.mutate(id);
  }
}
