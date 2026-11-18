export interface HttpLogTransportSettings {
  url?: string;
  authType?: string;
  token?: string;
  username?: string;
  password?: string;
}

export interface HttpLogTransportOptions {
  host: string;
  port: number;
  path: string;
  ssl: boolean;
  auth?: { bearer: string } | { username: string; password: string };
}

/** Returns Winston HTTP transport options when a log sink URL is configured. */
export function getHttpLogTransportOptions(
  settings: HttpLogTransportSettings,
): HttpLogTransportOptions | null {
  const address = settings.url?.trim();
  if (!address) return null;

  let url: URL;
  try {
    url = new URL(address);
  } catch {
    throw new Error('LOG_HTTP_URL must be an absolute HTTP or HTTPS URL');
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('LOG_HTTP_URL must use HTTP or HTTPS');
  }
  if (url.username || url.password) {
    throw new Error('Credentials must use LOG_HTTP_AUTH_TYPE and its matching variables');
  }
  if (url.hash) throw new Error('LOG_HTTP_URL must not include a fragment');

  const options: HttpLogTransportOptions = {
    host: url.hostname,
    port: url.port ? Number(url.port) : url.protocol === 'https:' ? 443 : 80,
    path: `${url.pathname}${url.search}`,
    ssl: url.protocol === 'https:',
  };

  switch ((settings.authType ?? 'none').trim().toLowerCase()) {
    case 'none':
    case '':
      break;
    case 'token': {
      const token = settings.token?.trim();
      if (!token) throw new Error('LOG_HTTP_TOKEN is required when LOG_HTTP_AUTH_TYPE=token');
      options.auth = { bearer: token };
      break;
    }
    case 'basic': {
      const username = settings.username?.trim();
      const password = settings.password;
      if (!username || !password) {
        throw new Error(
          'LOG_HTTP_USERNAME and LOG_HTTP_PASSWORD are required when LOG_HTTP_AUTH_TYPE=basic',
        );
      }
      options.auth = { username, password };
      break;
    }
    default:
      throw new Error('LOG_HTTP_AUTH_TYPE must be none, token, or basic');
  }

  return options;
}
