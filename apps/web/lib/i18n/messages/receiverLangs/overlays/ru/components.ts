import type { Shape } from '../../../../translate';
import type { he } from '../../../components/he';

/** components — ru overlay (Russian). */
export const components: Shape<typeof he> = {
  spinner: { loading: 'Загрузка' },
  loadMore: { label: 'Показать ещё' },
  breadcrumbs: { label: 'Навигационная цепочка' },
  toast: {
    region: 'Уведомления',
    dismiss: 'Закрыть уведомление',
  },
  errors: {
    generic: 'Что-то пошло не так. Попробуйте ещё раз.',
    network: 'Нет связи с сервером. Проверьте интернет и попробуйте ещё раз.',
    forbidden: 'У вас нет прав на это действие.',
    notFound: 'Не найдено — возможно, запись удалена.',
    validation: 'Некоторые поля заполнены неверно. Проверьте и попробуйте ещё раз.',
    tooMany: 'Слишком много попыток. Подождите немного и попробуйте снова.',
  },
  entitlement: {
    features: {
      advanced_analytics: 'Расширенная аналитика',
      accounting_export: 'Экспорт в бухгалтерию',
      whatsapp_alerts: 'Уведомления в WhatsApp',
      integrations: 'Интеграции',
      chain: 'Сеть филиалов',
      other: 'Эта функция',
    },
    compactTitle: 'Перейдите на платный тариф, чтобы открыть: {feature}',
    compactBody: 'Эта функция доступна на платных тарифах.',
    compactCta: 'К тарифам',
    title: 'Перейдите на платный тариф, чтобы открыть: {feature}',
    body: 'Функция «{feature}» доступна на платных тарифах. Смените тариф, чтобы получить полный доступ.',
    cta: 'Выбрать тариф',
    newWork: {
      trialGrace: 'Пробный период закончился {date}, новые накладные читаются до {until}',
      trialStopped: 'Новые накладные не читаются, пробный период закончился {date}',
      paymentFailed: 'Последний платёж не прошёл, новые накладные по-прежнему читаются',
      canceledUntil: 'Тариф отменён, новые накладные читаются до {until}',
      canceledOn: 'Новые накладные не читаются, тариф закончился {date}',
      canceled: 'Новые накладные не читаются, тариф отменён',
      management: 'Новые накладные сейчас не читаются, обратитесь к владельцу',
      floor: 'Новые накладные ждут, обратитесь к владельцу',
      kept: 'Всё, что уже есть, можно смотреть и скачивать',
      actions: { plans: 'Выбрать тариф', contact: 'Связаться с нами' },
    },
  },
  errorNotice: { title: 'Что-то пошло не так' },
  activity: {
    types: {
      invoice_received: 'Получена накладная',
      invoice_matched: 'Накладная сверена',
      discrepancy_approved: 'Запрошено у поставщика',
      discrepancy_rejected: 'Оплачено по счёту',
      alias_learned: 'Система запомнила название товара',
      sync_completed: 'Синхронизация завершена',
      other: 'Обновление',
    },
    invoiceReceivedNumbered: 'Получена накладная {number}',
    consolidatedReceivedNumbered: 'Получена сводная накладная {number}',
    inclVat: '{amount} с НДС',
    exclVat: '{amount} без НДС', // review
    vat: '{amount} НДС', // review
    supplierAgreed: 'Ответ поставщика: согласны', // review
    lines: '{count, plural, other {Строк: #}}', // review
    matchesOrder: 'совпадает с заказом и приёмкой товара',
    matchesReceipt: 'совпадает с полученным товаром', // review
    awaitingDeliveryNotes: 'ожидает сверки с документами поставок за эту неделю',
    invoiceMatchedNumbered: 'Накладная {number} сверена',
    discrepancyOne: '1 расхождение',
    discrepancies: 'Расхождений: {count}',
    potentialLoss: '{amount} в расхождениях',
    savings: 'Запрошено {amount}',
    matchesOrderAndReceipt: 'совпадает с заказом и приёмкой товара',
    awaitingMonthlyMatch: 'ожидает сверки с документами поставок за этот месяц',
    awaitingPoLink: 'ожидает привязки к заказу',
    noPoLinked: 'заказ не привязан',
    toReviewOne: '1 расхождение на проверку',
    toReview: 'На проверку расхождений: {count}',
    empty: 'Пока нет событий.',
  },
};
