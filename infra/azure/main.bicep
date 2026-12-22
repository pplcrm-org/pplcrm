// pplCRM per-region Azure infrastructure.
//
// Captures one region's data + compute plane so additional regions (US, EU) are a param change,
// not a manual re-walk of deploy/PROD-CHECKLIST.md. Deploy into a per-region resource group:
//
//   az group create -n pplcrm-cad-prod -l canadacentral
//   az deployment group create -g pplcrm-cad-prod -f infra/azure/main.bicep \
//     -p @infra/azure/canadacentral.bicepparam
//
// WIP: currently provisions Postgres (server + pplcrm db + extension allow-list + firewall).
// Blob storage and the pplcrm-api Container App are appended as the checklist reaches them.
//
// NOTE: region 1 (Canada Central) was first stood up by hand with server name `pplcrm-pg`. This
// template names servers `pplcrm-pg-<regionCode>` by default; pass `pgServerName: 'pplcrm-pg'` in the
// Canada params to match the existing server, or accept the suffixed name for a fresh build.

@description('Azure region, e.g. canadacentral, eastus, westeurope.')
param location string

@description('Short region code used in resource names, e.g. cad, use, euw.')
param regionCode string

@description('PostgreSQL administrator username (not a true superuser on Flexible Server).')
param pgAdminUser string

@description('PostgreSQL administrator password.')
@secure()
param pgAdminPassword string

@description('Override the server name. Defaults to pplcrm-pg-<regionCode>.')
param pgServerName string = 'pplcrm-pg-${regionCode}'

@description('PostgreSQL compute tier.')
param pgTier string = 'Burstable'

@description('PostgreSQL SKU.')
param pgSkuName string = 'Standard_B1ms'

@description('PostgreSQL storage size (GB).')
param pgStorageGb int = 32

@description('PostgreSQL major version.')
param pgVersion string = '16'

@description('Optional admin client IP allowed through the firewall (for manual migrations). Empty = skip.')
param adminClientIp string = ''

@description('Storage account name (globally unique, 3-24 lowercase alphanumeric). Defaults to pplcrm<regionCode>storage.')
param storageAccountName string = 'pplcrm${regionCode}storage'

resource pg 'Microsoft.DBforPostgreSQL/flexibleServers@2024-08-01' = {
  name: pgServerName
  location: location
  sku: {
    name: pgSkuName
    tier: pgTier
  }
  properties: {
    version: pgVersion
    administratorLogin: pgAdminUser
    administratorLoginPassword: pgAdminPassword
    storage: {
      storageSizeGB: pgStorageGb
    }
    highAvailability: {
      mode: 'Disabled'
    }
    backup: {
      backupRetentionDays: 7
      geoRedundantBackup: 'Disabled'
    }
    network: {
      publicNetworkAccess: 'Enabled'
    }
  }
}

// Allow-list the extensions: the two the schema baseline creates (pg_trgm, pgcrypto), and
// pg_stat_statements for finding slow queries. Azure blocks CREATE EXTENSION until they appear here.
resource pgExtensions 'Microsoft.DBforPostgreSQL/flexibleServers/configurations@2024-08-01' = {
  parent: pg
  name: 'azure.extensions'
  properties: {
    value: 'PG_TRGM,PGCRYPTO,PG_STAT_STATEMENTS'
    source: 'user-override'
  }
}

// Finding slow queries (README.md, "Slow queries"). All take effect without a restart.
var pgObservability = [
  // Count calls and time per query. Azure loads the library already, with tracking off.
  { name: 'pg_stat_statements.track', value: 'top' }
  // Log every statement that takes a second or more...
  { name: 'log_min_duration_statement', value: '1000' }
  // ...without its parameter values, which are supporters' names, emails and addresses.
  { name: 'log_parameter_max_length', value: '0' }
  // Keep the log files downloadable for a week. Without this nothing can read them.
  { name: 'logfiles.download_enable', value: 'on' }
  { name: 'logfiles.retention_days', value: '7' }
]

// One at a time: the server refuses a setting while it is still applying another.
@batchSize(1)
resource pgObservabilitySettings 'Microsoft.DBforPostgreSQL/flexibleServers/configurations@2024-08-01' = [
  for setting in pgObservability: {
    parent: pg
    name: setting.name
    properties: {
      value: setting.value
      source: 'user-override'
    }
    dependsOn: [pgExtensions]
  }
]

resource pgDatabase 'Microsoft.DBforPostgreSQL/flexibleServers/databases@2024-08-01' = {
  parent: pg
  name: 'pplcrm'
  properties: {
    charset: 'UTF8'
    collation: 'en_US.utf8'
  }
}

// 0.0.0.0-0.0.0.0 is Azure's sentinel for "allow other Azure services" (e.g. the Container App).
resource fwAzureServices 'Microsoft.DBforPostgreSQL/flexibleServers/firewallRules@2024-08-01' = {
  parent: pg
  name: 'AllowAzureServices'
  properties: {
    startIpAddress: '0.0.0.0'
    endIpAddress: '0.0.0.0'
  }
}

resource fwAdminClient 'Microsoft.DBforPostgreSQL/flexibleServers/firewallRules@2024-08-01' = if (!empty(adminClientIp)) {
  parent: pg
  name: 'AllowAdminClient'
  properties: {
    startIpAddress: adminClientIp
    endIpAddress: adminClientIp
  }
}

// --- Blob storage (private 'uploads' container; backend hands out SAS URLs) ---
resource storage 'Microsoft.Storage/storageAccounts@2023-05-01' = {
  name: storageAccountName
  location: location
  sku: {
    name: 'Standard_LRS'
  }
  kind: 'StorageV2'
  properties: {
    minimumTlsVersion: 'TLS1_2'
    allowBlobPublicAccess: false
    supportsHttpsTrafficOnly: true
  }
}

resource blobService 'Microsoft.Storage/storageAccounts/blobServices@2023-05-01' = {
  parent: storage
  name: 'default'
  properties: {
    // A deleted file can be restored for 7 days, the same as the database's point-in-time restore
    // and the retention stated on the website.
    deleteRetentionPolicy: {
      enabled: true
      days: 7
    }
    containerDeleteRetentionPolicy: {
      enabled: true
      days: 7
    }
  }
}

resource uploadsContainer 'Microsoft.Storage/storageAccounts/blobServices/containers@2023-05-01' = {
  parent: blobService
  name: 'uploads'
  properties: {
    publicAccess: 'None'
  }
}

// --- Monitoring lives in monitoring.bicep ---
// Split out deliberately: monitoring references the Postgres server via `existing`, so CI
// (.github/workflows/deploy-infra.yml) can deploy it without pgAdminPassword. This template
// stays the manual, password-bearing data-plane deploy.

output pgServerNameOut string = pg.name
output pgFqdn string = pg.properties.fullyQualifiedDomainName
output storageAccountNameOut string = storage.name
