export type DeliveryType =
  | 'Produto Físico'
  | 'Chave (Key)'
  | 'Conta'
  | 'Ativação Direta (Conta)'
  | 'Assinatura / Serviço';

export type ItemType =
  | 'physical'
  | 'digital_key'
  | 'direct_activation'
  | 'account'
  | 'subscription'
  | 'service';

export type CurrencyCode = 'BRL' | 'USD';
export type CurrencyFilter = 'ALL' | CurrencyCode;

export type ProductCategory =
  | 'Auto'
  | 'Geral'
  | 'Jogos'
  | 'Software'
  | 'Hardware'
  | 'Eletrônicos'
  | 'Casa e Eletro'
  | 'Moda e Esporte'
  | 'Saúde e Beleza'
  | 'Livros'
  | 'Outros';

export interface Coupon {
  code: string;
  title: string;
  store_name: string;
  discount_percent?: number | null;
  discount_fixed?: number | null;
  min_spend?: number | null;
  estimated_price_with_coupon?: number | null;
  estimated_savings?: number | null;
  validated_for_product?: boolean;
  validation_summary?: string;
  expires_at_brt?: string | null;
  conditions?: string | null;
  url: string;
  source_url: string;
  source: string;
  status: string;
}

export type PriceVerdict =
  | 'menor_historico'
  | 'abaixo_media'
  | 'na_media'
  | 'acima_media'
  | 'sem_historico';

export interface PriceInsight {
  lowest_price: number;
  average_price: number;
  samples: number;
  verdict: PriceVerdict;
  label: string;
}

export interface PriceSnapshot {
  key: string;
  name: string;
  store: string;
  currency: CurrencyCode;
  price: number;
  recorded_at: string;
}

export interface QuickLink {
  name: string;
  store: string;
  url: string;
  category: Exclude<ProductCategory, 'Auto'>;
  reason: string;
}

export interface Offer {
  name: string;
  store: string;
  kind: 'Loja oficial' | 'Revendedor' | 'Comparador / Loja' | 'RSS' | 'URL Direta' | 'Google Shopping';
  delivery_type: DeliveryType;
  item_type?: ItemType;
  currency: CurrencyCode;
  original_price: number;
  original_price_brl_estimated?: number;
  price: number;
  price_brl_estimated?: number;
  discount: number;
  url: string;
  thumb?: string;
  seller?: string;
  shipping_info?: string;
  relevance?: number;
  checked_at?: string;
  coupons?: Coupon[];
  price_insight?: PriceInsight;
}

export interface SearchResponse {
  offers: Offer[];
  quick_links: QuickLink[];
  errors: string[];
  usd_to_brl_rate: number | null;
  detected_category: Exclude<ProductCategory, 'Auto'>;
  providers_used: string[];
  coupons_checked: boolean;
}

export interface RssFeedConfig {
  name?: string;
  url: string;
}

export interface LastOfferSummary {
  store: string;
  currency: CurrencyCode;
  original_price: number;
  price: number;
  discount: number;
  price_brl_estimated?: number;
  original_price_brl_estimated?: number;
  url?: string;
}

export interface MonitorItem {
  id: string;
  name: string;
  product_url?: string;
  category: string;
  currency_filter?: CurrencyFilter;
  target_price: number | null;
  min_discount: number | null;
  sources: string[];
  channels: string[];
  destinations: Record<string, string>;
  frequency: string;
  include_coupons?: boolean;
  active: boolean;
  created_at: string;
  last_checked?: string;
  last_offer?: LastOfferSummary;
}

export interface AlertRecord extends Offer {
  id: string;
  item_id: string;
  dedup_key: string;
  created_at: string;
  notified: string;
  notification_errors?: string[];
}

export interface RuntimeConfig {
  rss_feeds?: RssFeedConfig[];
  telegram_bot_token?: string;
  telegram_chat_id?: string;
  whatsapp_token?: string;
  whatsapp_phone_number_id?: string;
  whatsapp_api_version?: string;
  smtp_host?: string;
  smtp_port?: number | string;
  smtp_user?: string;
  smtp_password?: string;
  smtp_from?: string;
}

export interface ScanItemResult {
  item_id: string;
  item: string;
  offers: Offer[];
  quick_links?: QuickLink[];
  alerts: AlertRecord[];
  errors: string[];
  usd_to_brl_rate: number | null;
  detected_category?: ProductCategory;
}
