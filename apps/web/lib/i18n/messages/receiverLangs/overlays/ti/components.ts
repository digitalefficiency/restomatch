import type { Shape } from '../../../../translate';
import type { he } from '../../../components/he';

/** components — ti overlay (Tigrinya). */
export const components: Shape<typeof he> = {
  spinner: { loading: 'ይጽዓን ኣሎ' },
  loadMore: { label: 'ተወሳኺ ኣርእዩ' },
  breadcrumbs: { label: 'መንገዲ ገጽ' },
  toast: {
    region: 'መልእኽትታት',
    dismiss: 'መልእኽቲ ዕጸዉ',
  },
  errors: {
    generic: 'ገለ ጌጋ ተፈጢሩ። በጃኹም ደጊምኩም ፈትኑ።',
    network: 'ናብ ሰርቨር ክበጽሕ ኣይከኣለን። ኢንተርነትኩም ኣረጋግጹ እሞ ደጊምኩም ፈትኑ።',
    forbidden: 'ነዚ ንምግባር ፍቓድ የብልኩምን።',
    notFound: 'ኣይተረኽበን — ተደምሲሱ ክኸውን ይኽእል።',
    validation: 'ገለ ዝመላእኩምዎ ሓበሬታ ጌጋ እዩ። በጃኹም ኣረጋግጹ እሞ ደጊምኩም ፈትኑ።',
    tooMany: 'ብዙሕ ፈተነታት። ቁሩብ ተጸበዩ እሞ ደጊምኩም ፈትኑ።',
  },
  entitlement: {
    features: {
      advanced_analytics: 'ዕሙቕ ትንተና',
      accounting_export: 'ምውጻእ ናብ ሕሳብ',
      whatsapp_alerts: 'መጠንቀቕታ WhatsApp',
      integrations: 'ምትእስሳር ምስ ካልእ ሲስተም',
      chain: 'መርበብ ጨንፈራት',
      other: 'እዚ ኣገልግሎት',
    },
    compactTitle: '{feature} ንምኽፋት ኣመሓይሹ',
    compactBody: 'እዚ ኣገልግሎት ኣብ ናይ ክፍሊት ፓኬጃት ጥራይ ይርከብ።',
    compactCta: 'ፓኬጃት ርኣዩ',
    title: '{feature} ንምኽፋት ፓኬጅኩም ኣመሓይሹ',
    body: '{feature} ኣብ ናይ ክፍሊት ፓኬጃት ይርከብ። ምሉእ ተበጻሕነት ንምርካብ ኣካውንትኩም ኣመሓይሹ።',
    cta: 'ፓኬጃት ርኣዩ እሞ ኣመሓይሹ',
    newWork: {
      trialGrace: 'ናይ ፈተነ ግዜ ብ{date} ተወዲኡ፡ ሓደስቲ ፋቱራታት ክሳብ {until} ይንበቡ',
      trialStopped: 'ሓደስቲ ፋቱራታት ኣይንበቡን ኣለዉ፡ ናይ ፈተነ ግዜ ብ{date} ተወዲኡ',
      paymentFailed: 'ናይ መወዳእታ ክፍሊት ኣይሓለፈን፡ ሓደስቲ ፋቱራታት ግን ይንበቡ ኣለዉ',
      canceledUntil: 'ውጥን ተሰሪዙ፡ ሓደስቲ ፋቱራታት ክሳብ {until} ይንበቡ',
      canceledOn: 'ሓደስቲ ፋቱራታት ኣይንበቡን ኣለዉ፡ ውጥን ብ{date} ተወዲኡ',
      canceled: 'ሓደስቲ ፋቱራታት ኣይንበቡን ኣለዉ፡ ውጥን ተሰሪዙ',
      management: 'ሓደስቲ ፋቱራታት ሕጂ ኣይንበቡን ኣለዉ፡ ንዋና ቤት ምግቢ ኣዘራርቡ',
      floor: 'ሓደስቲ ፋቱራታት ይጽበዩ ኣለዉ፡ ንዋና ቤት ምግቢ ኣዘራርቡ',
      kept: 'ኩሉ ዘሎ ክርአን ክወርድን ክፉት እዩ',
      actions: { plans: 'ውጥን ምረጹ', contact: 'ኣዘራርቡና' },
    },
  },
  errorNotice: { title: 'ገለ ጌጋ ተፈጢሩ' },
  activity: {
    types: {
      invoice_received: 'ፋቱራ በጺሑ',
      invoice_matched: 'ፋቱራ ተሰማሚዑ',
      discrepancy_approved: 'ካብ ኣቕራቢ ተሓቲቱ',
      discrepancy_rejected: 'ከም ዝተሓተመ ተኸፊሉ',
      alias_learned: 'ሓድሽ ስም ኣቕሓ ተማሂሩ',
      sync_completed: 'ምትእስሳር ሓበሬታ ተዛዚሙ',
      other: 'ሓድሽ ሓበሬታ',
    },
    invoiceReceivedNumbered: 'ፋቱራ {number} በጺሑ',
    consolidatedReceivedNumbered: 'ሓባራዊ ፋቱራ {number} በጺሑ',
    inclVat: '{amount} ምስ ቫት',
    exclVat: '{amount} ቅድሚ ቫት', // review
    vat: '{amount} ቫት', // review
    supplierAgreed: 'ኣቕራቢ መሊሱ፦ ይስማዕምዑ', // review
    lines: '{count, plural, =1 {ሓደ መስመር} other {# መስመራት}}', // review
    matchesOrder: 'ምስ ትእዛዝን ምቕባል ኣቕሓን ይሰማማዕ',
    matchesReceipt: 'ምስ ዝተቐበልናዮ ኣቕሓ ይሰማማዕ', // review
    awaitingDeliveryNotes: 'ምስ ናይዚ ሰሙን ወረቐት ኣቕርቦት ክነጻጸር ይጽበ ኣሎ',
    invoiceMatchedNumbered: 'ፋቱራ {number} ተሰማሚዑ',
    discrepancyOne: '1 ፍልልይ',
    discrepancies: '{count} ፍልልያት',
    potentialLoss: '{amount} ኣብ ፍልልያት',
    savings: 'ተሓቲቱ {amount}',
    matchesOrderAndReceipt: 'ምስ ትእዛዝን ኣቕርቦትን ይሰማማዕ',
    awaitingMonthlyMatch: 'ምስ ናይዚ ወርሒ ወረቐት ኣቕርቦት ክነጻጸር ይጽበ ኣሎ',
    awaitingPoLink: 'ምስ ትእዛዝ ክተኣሳሰር ይጽበ ኣሎ',
    noPoLinked: 'ዝተኣሳሰረ ትእዛዝ የለን',
    toReviewOne: '1 ፍልልይ ንምርመራ',
    toReview: '{count} ፍልልያት ንምርመራ',
    empty: 'ገና ዝኾነ ንጥፈት የለን።',
  },
};
