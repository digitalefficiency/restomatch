import type { Shape } from '../../../../translate';
import type { he } from '../../../components/he';

/** components — ar overlay (Arabic). */
export const components: Shape<typeof he> = {
  spinner: { loading: 'جارٍ التحميل' },
  loadMore: { label: 'عرض المزيد' },
  breadcrumbs: { label: 'مسار التنقل' },
  toast: {
    region: 'الإشعارات',
    dismiss: 'إغلاق الإشعار',
  },
  errors: {
    generic: 'حدث خطأ. حاول مرة أخرى.',
    network: 'لا يوجد اتصال بالخادم. تحقّق من الاتصال وحاول مرة أخرى.',
    forbidden: 'ليست لديك صلاحية لفعل ذلك.',
    notFound: 'غير موجود — ربما تم حذفه.',
    validation: 'بعض الحقول غير صحيحة. راجِعها وحاول مرة أخرى.',
    tooMany: 'محاولات كثيرة جدًا. انتظر قليلًا وحاول مرة أخرى.',
  },
  entitlement: {
    features: {
      advanced_analytics: 'تحليلات متقدمة',
      accounting_export: 'تصدير للمحاسبة',
      whatsapp_alerts: 'تنبيهات واتساب',
      integrations: 'الربط مع أنظمة أخرى',
      chain: 'سلسلة فروع',
      other: 'هذه الميزة',
    },
    compactTitle: 'قم بالترقية لتفعيل {feature}',
    compactBody: 'هذه الميزة متاحة في الخطط المدفوعة.',
    compactCta: 'عرض الخطط',
    title: 'قم بترقية خطتك لتفعيل {feature}',
    body: 'ميزة {feature} متاحة في الخطط المدفوعة. قم بترقية حسابك للحصول على كل الميزات.',
    cta: 'عرض الخطط والترقية',
    newWork: {
      trialGrace: 'انتهت الفترة التجريبية في {date}، والفواتير الجديدة تُقرأ حتى {until}',
      trialStopped: 'الفواتير الجديدة لا تُقرأ، انتهت الفترة التجريبية في {date}',
      paymentFailed: 'لم تنجح عملية الدفع الأخيرة، والفواتير الجديدة ما زالت تُقرأ',
      canceledUntil: 'أُلغيت الخطة، والفواتير الجديدة تُقرأ حتى {until}',
      canceledOn: 'الفواتير الجديدة لا تُقرأ، انتهت الخطة في {date}',
      canceled: 'الفواتير الجديدة لا تُقرأ، أُلغيت الخطة',
      management: 'الفواتير الجديدة لا تُقرأ الآن، تحدثوا مع صاحب المطعم',
      floor: 'الفواتير الجديدة في الانتظار، تحدثوا مع صاحب المطعم',
      kept: 'كل ما هو موجود متاح للعرض والتنزيل',
      actions: { plans: 'اختاروا خطة', contact: 'تواصلوا معنا' },
    },
  },
  errorNotice: { title: 'حدث خطأ' },
  activity: {
    types: {
      invoice_received: 'تم استلام فاتورة',
      invoice_matched: 'تمت مطابقة فاتورة',
      discrepancy_approved: 'طُلب من المورد',
      discrepancy_rejected: 'دُفع كما فُوتر',
      alias_learned: 'تعلّم النظام اسم منتج',
      sync_completed: 'تمت المزامنة',
      other: 'تحديث',
    },
    invoiceReceivedNumbered: 'تم استلام الفاتورة {number}',
    consolidatedReceivedNumbered: 'تم استلام الفاتورة المجمّعة {number}',
    inclVat: '{amount} شامل الضريبة',
    exclVat: '{amount} قبل الضريبة', // review
    vat: '{amount} ضريبة', // review
    supplierAgreed: 'ردّ المورد: موافقون', // review
    lines: '{count, plural, one {سطر واحد} two {سطران} few {# أسطر} many {# سطرًا} other {# سطر}}', // review
    matchesOrder: 'مطابقة للطلبية ولاستلام البضاعة',
    matchesReceipt: 'مطابقة للبضاعة المستلمة', // review
    awaitingDeliveryNotes: 'بانتظار المطابقة مع إشعارات التسليم لهذا الأسبوع',
    invoiceMatchedNumbered: 'تمت مطابقة الفاتورة {number}',
    discrepancyOne: 'فرق واحد',
    discrepancies: '{count} فروق',
    potentialLoss: '{amount} في الفروقات',
    savings: 'طُلب {amount}',
    matchesOrderAndReceipt: 'مطابقة للطلبية ولاستلام البضاعة',
    awaitingMonthlyMatch: 'بانتظار المطابقة مع إشعارات التسليم لهذا الشهر',
    awaitingPoLink: 'بانتظار الربط بطلبية',
    noPoLinked: 'لا توجد طلبية مرتبطة',
    toReviewOne: 'فرق واحد للمراجعة',
    toReview: '{count} فروق للمراجعة',
    empty: 'لا يوجد نشاط بعد.',
  },
};
