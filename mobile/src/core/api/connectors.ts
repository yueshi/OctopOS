import type { HttpClient } from './http';
import type { ConnectorInstanceSummary } from './types';

/** Visible connector instances. Read-only on mobile. */
export class ConnectorsApi {
  constructor(private readonly http: HttpClient) {}

  list(): Promise<ConnectorInstanceSummary[]> {
    return this.http.get('/api/connector-instances');
  }
}
