import type { LegalLocale } from '../../domain/legal.ts';
import {
  SHONCHOY_SUBSCRIPTION_MONTHLY_BDT,
  SHONCHOY_SUBSCRIPTION_RECEIVE_NUMBER,
  SHONCHOY_SUBSCRIPTION_YEARLY_BDT,
} from '../../services/subscriptionBilling.ts';

export interface LegalSection {
  heading: string;
  paragraphs: string[];
}

export interface LegalDocument {
  title: string;
  sections: LegalSection[];
}

export const SUPPORT_EMAIL = 'hopetheorylabs@gmail.com';
export const SUPPORT_PHONE = '01718463471';

const bnDigits = (value: string | number) =>
  String(value).replace(/[0-9]/g, (d) => '০১২৩৪৫৬৭৮৯'[Number(d)]);
const taka = (amount: number, locale: LegalLocale) =>
  locale === 'bn' ? `৳${bnDigits(amount.toLocaleString('en-US'))}` : `৳${amount.toLocaleString('en-US')}`;

/**
 * The published legal text. The English and Bangla versions say the same
 * thing; when one changes, change the other and bump LEGAL_VERSION in
 * domain/legal.ts so owners are asked to accept again.
 */
export function privacyPolicy(locale: LegalLocale): LegalDocument {
  if (locale === 'bn') {
    return {
      title: 'গোপনীয়তা নীতি',
      sections: [
        {
          heading: 'আমরা কারা',
          paragraphs: [
            'সঞ্চয় (Shonchoy) দোকানের বিক্রি, বাকি, পেমেন্ট ও স্টকের হিসাব রাখার একটি সেবা। এটি পরিচালনা করে Hope Theory Labs। এই নীতি বলে আমরা কোন তথ্য রাখি, কেন রাখি এবং আপনি কী করতে পারেন।',
          ],
        },
        {
          heading: 'আমরা কোন তথ্য রাখি',
          paragraphs: [
            'আপনার Google অ্যাকাউন্ট থেকে নাম, ইমেইল ও অ্যাকাউন্ট আইডি; আপনার দেওয়া দোকানের তথ্য; আপনার লেখা কাস্টমার, পণ্য, স্টক, ইনভয়েস, পেমেন্ট ও ক্রেডিট নোটের রেকর্ড; এবং আপনি কোন সংস্করণের শর্তাবলী কবে মেনে নিয়েছেন।',
            'সেবা চালু রাখতে প্রযুক্তিগত লগও রাখা হয়: অনুরোধের সময়, ত্রুটির বিবরণ ও অতিরিক্ত অনুরোধ ঠেকানোর গণনা। এই লগে আমরা ইমেইল, ফোন নম্বর ও লগইন টোকেন মুছে ফেলি এবং শুধু আপনার অ্যাকাউন্ট আইডি রাখি।',
          ],
        },
        {
          heading: 'আপনার কাস্টমারদের তথ্য',
          paragraphs: [
            'আপনি আপনার কাস্টমারদের নাম, ফোন নম্বর বা ঠিকানা লিখলে সেই তথ্যের দায়িত্ব আপনার। শুধু দোকান চালাতে যা দরকার তাই লিখুন, আর কাস্টমার চাইলে তাদের তথ্য সংশোধন বা মুছে দিন। আমরা এই তথ্য শুধু আপনার জন্য সংরক্ষণ করি।',
          ],
        },
        {
          heading: 'আমরা তথ্য কীভাবে ব্যবহার করি',
          paragraphs: [
            'শুধু সাইন-ইন করা দোকান মালিককে সেবা দিতে, হিসাব সঠিক রাখতে, ব্যাকআপ ও রিস্টোর চালাতে, অপব্যবহার ঠেকাতে এবং ত্রুটি খুঁজে ঠিক করতে। আমরা দোকান বা কাস্টমারের তথ্য বিক্রি করি না এবং বিজ্ঞাপনের জন্য ব্যবহার করি না।',
          ],
        },
        {
          heading: 'তথ্য কোথায় থাকে এবং কারা প্রক্রিয়া করে',
          paragraphs: [
            'হিসাবের তথ্য ও সাইন-ইন Google Firebase-এ থাকে; পরিকল্পনা অনুযায়ী ডেটাবেস ভারতের মুম্বাইয়ে Google-এর ডেটা সেন্টারে থাকবে। অ্যাপ ও সার্ভার চলে Vercel-এ। ত্রুটির রিপোর্ট চালু থাকলে তা Sentry-তে যায়, সেখানেও ইমেইল ও ফোন নম্বর মুছে পাঠানো হয়।',
            'অফলাইনে কাজ চালাতে আপনার ফোন বা কম্পিউটারের ব্রাউজারে দোকানের তথ্যের একটি কপি রাখা হয়, আর সংযোগ ছাড়া করা বিক্রি পাঠানো পর্যন্ত সেখানে থাকে। সাইন আউট করলে তথ্যের কপি মুছে যায়; না পাঠানো বিক্রি থেকে যায়, যাতে হারিয়ে না যায়।',
            'এই প্রতিষ্ঠানগুলো শুধু সঞ্চয় চালানোর জন্য তথ্য প্রক্রিয়া করে। আইনে বাধ্য হলে ছাড়া আমরা অন্য কাউকে তথ্য দিই না।',
          ],
        },
        {
          heading: 'নিরাপত্তা',
          paragraphs: [
            'প্রতিটি দোকানের তথ্য আলাদা রাখা হয়, আর শুধু সেই দোকানের মালিক ও মালিকের আমন্ত্রণ করা ক্যাশিয়ার তা দেখতে পারেন। টাকার প্রতিটি হিসাব সার্ভারে যাচাই করে লেখা হয়। সব সংযোগ এনক্রিপ্ট করা।',
          ],
        },
        {
          heading: 'তথ্য ডাউনলোড ও মুছে ফেলা',
          paragraphs: [
            'অ্যাকাউন্ট পাতা থেকে আপনি যেকোনো সময় পুরো হিসাবের ব্যাকআপ ডাউনলোড করতে পারেন। অ্যাকাউন্ট বন্ধ বা তথ্য মুছতে চাইলে নিচের ঠিকানায় যোগাযোগ করুন। শুধু-দেখা অবস্থায় থাকা অ্যাকাউন্টের তথ্য মুছে ফেলা হয় না।',
            'অনুরোধ পাওয়ার ৩০ দিনের মধ্যে আমরা দোকানের হিসাব, কাস্টমার, পণ্য ও কর্মীর তথ্য মুছে ফেলি। কোনো ব্যাকআপ কপিতে থাকলে তা আরও ৩০ দিনের মধ্যে মুছে যায়। আপনি কোন শর্তাবলী কবে মেনে নিয়েছেন এবং সাবস্ক্রিপশন পেমেন্টের রেকর্ড আইন যতদিন রাখতে বলে ততদিন রাখা হয়। আপনার নিজের ফোন বা কম্পিউটারে থাকা কপি সাইন আউট করলে মুছে যায়।',
          ],
        },
        {
          heading: 'যোগাযোগ',
          paragraphs: [
            `গোপনীয়তা বা সাহায্যের জন্য: ${SUPPORT_EMAIL} অথবা ${bnDigits(SUPPORT_PHONE)}।`,
          ],
        },
        {
          heading: 'পরিবর্তন',
          paragraphs: [
            'এই নীতি বদলালে নতুন তারিখ দেওয়া হবে, এবং বড় পরিবর্তন হলে অ্যাপ ব্যবহারের আগে আপনাকে নতুন সংস্করণ মেনে নিতে বলা হবে।',
          ],
        },
      ],
    };
  }
  return {
    title: 'Privacy Policy',
    sections: [
      {
        heading: 'Who we are',
        paragraphs: [
          'Shonchoy is a service for keeping a shop’s sales, dues, payments and stock. It is run by Hope Theory Labs. This policy says what we keep, why, and what you can do about it.',
        ],
      },
      {
        heading: 'What we keep',
        paragraphs: [
          'From your Google account: your name, email and account id. The shop details you enter. The customer, item, stock, invoice, payment and credit-note records you create. Which version of these terms you accepted, and when.',
          'To run the service we also keep technical logs: request timing, error details and the counts used to stop abuse. We remove emails, phone numbers and sign-in tokens from these logs and keep only your account id.',
        ],
      },
      {
        heading: 'Your customers’ details',
        paragraphs: [
          'When you enter your customers’ names, phone numbers or addresses, you are responsible for that information. Enter only what you need to run your shop, and correct or remove a customer’s details when they ask. We store this information only on your behalf.',
        ],
      },
      {
        heading: 'How we use it',
        paragraphs: [
          'Only to provide Shonchoy to the signed-in shop owner, keep the books consistent, run backups and restores, prevent abuse, and find and fix errors. We do not sell shop or customer data and do not use it for advertising.',
        ],
      },
      {
        heading: 'Where it is kept and who processes it',
        paragraphs: [
          'Ledger data and sign-in are on Google Firebase; the database is planned to be in Google’s data centres in Mumbai, India. The app and server run on Vercel. When error tracking is turned on, error reports go to Sentry, also with emails and phone numbers removed.',
          'So the shop keeps working without a connection, a copy of the shop’s data is kept in the browser on your phone or computer, and sales made offline stay there until they are sent. Signing out removes the copy of the data; unsent sales stay so they are not lost.',
          'These companies process data only to run Shonchoy. We do not give data to anyone else unless the law requires it.',
        ],
      },
      {
        heading: 'Security',
        paragraphs: [
          'Each shop’s records are kept separate and only that shop’s owner and the cashiers the owner invites can see them. Every money record is checked and written by the server. All connections are encrypted.',
        ],
      },
      {
        heading: 'Download and deletion',
        paragraphs: [
          'You can download a full backup of your books from the Account page at any time. To close your account or delete your data, contact us below. An account that is view-only is not deleted.',
          'Within 30 days of your request we delete the shop’s books, customers, items and staff details. Any copy in a backup is removed within a further 30 days. We keep the record of which terms you accepted and when, and your subscription payment records, for as long as the law requires. The copy on your own phone or computer is removed when you sign out.',
        ],
      },
      {
        heading: 'Contact',
        paragraphs: [`For privacy questions or help: ${SUPPORT_EMAIL} or ${SUPPORT_PHONE}.`],
      },
      {
        heading: 'Changes',
        paragraphs: [
          'When this policy changes it gets a new date, and after a significant change you will be asked to accept the new version before you keep using the app.',
        ],
      },
    ],
  };
}

export function termsOfService(locale: LegalLocale): LegalDocument {
  const monthly = taka(SHONCHOY_SUBSCRIPTION_MONTHLY_BDT, locale);
  const yearly = taka(SHONCHOY_SUBSCRIPTION_YEARLY_BDT, locale);
  if (locale === 'bn') {
    const number = bnDigits(SHONCHOY_SUBSCRIPTION_RECEIVE_NUMBER);
    return {
      title: 'ব্যবহারের শর্তাবলী',
      sections: [
        {
          heading: 'এই শর্তাবলী',
          paragraphs: [
            'সঞ্চয় ব্যবহার করে আপনি Hope Theory Labs-এর সাথে এই শর্তাবলীতে সম্মত হচ্ছেন। আপনি যদি কোনো প্রতিষ্ঠানের হয়ে ব্যবহার করেন, তবে আপনি নিশ্চিত করছেন যে সেই প্রতিষ্ঠানের পক্ষে সম্মতি দেওয়ার অধিকার আপনার আছে।',
          ],
        },
        {
          heading: 'সেবা',
          paragraphs: [
            'সঞ্চয় দোকান মালিককে বিক্রি, পেমেন্ট, বাকি ও স্টক লিখে রাখার সুবিধা দেয়। সেবা উন্নত করতে আমরা ফিচার যোগ, বদল বা বন্ধ করতে পারি; বড় পরিবর্তনের আগে জানানো হবে।',
          ],
        },
        {
          heading: 'অ্যাকাউন্ট ও সঠিক ব্যবহার',
          paragraphs: [
            'নিজের বা ব্যবহারের অনুমতি আছে এমন Google অ্যাকাউন্ট ব্যবহার করুন এবং তা সুরক্ষিত রাখুন। শুধু সেই তথ্য লিখুন যা রাখার অধিকার আপনার আছে। অন্যের অ্যাকাউন্টে ঢোকার চেষ্টা, সেবা ব্যাহত করা বা বেআইনি কাজে ব্যবহার করবেন না।',
          ],
        },
        {
          heading: 'আপনার হিসাব আপনার',
          paragraphs: [
            'আপনার লেখা হিসাব ও রেকর্ড আপনারই থাকে, এবং আপনি যেকোনো সময় তা ডাউনলোড করতে পারেন। সঞ্চয় সফটওয়্যার, নাম ও ডিজাইনের মালিক Hope Theory Labs; সাবস্ক্রিপশন কিনলে সফটওয়্যারের মালিকানা দেওয়া হয় না। সঞ্চয় ওপেন-সোর্স পণ্য নয়।',
          ],
        },
        {
          heading: 'ট্রায়াল, মূল্য ও পেমেন্ট',
          paragraphs: [
            `নতুন দোকান ৭ দিন বিনামূল্যে ব্যবহার করতে পারে। এরপর মূল্য মাসে ${monthly} অথবা বছরে ${yearly}, যদি না অ্যাপে অন্য মূল্য দেখানো হয়।`,
            `পেমেন্ট বিকাশ বা নগদে ${number} নম্বরে পাঠান, তারপর ট্রানজেকশন আইডি (TrxID) ও দোকানের নাম ${SUPPORT_EMAIL} বা ${bnDigits(SUPPORT_PHONE)}-এ জানান। অ্যাপে অনলাইন পেমেন্ট চালু হলে সেটিও ব্যবহার করা যাবে।`,
            'পেমেন্ট ছাড়া ট্রায়াল শেষ হলে অ্যাকাউন্ট শুধু-দেখা অবস্থায় যায়: পুরনো হিসাব দেখা ও ডাউনলোড করা যাবে, কিন্তু নতুন বিক্রি বা হিসাব যোগ করা যাবে না। চালু সাবস্ক্রিপশনের পেমেন্ট সময়মতো না এলে ৭ দিন অতিরিক্ত সময় দেওয়া হয়, তারপর একই নিয়ম। পেমেন্ট হলে পুরো সুবিধা ফিরে আসে। আপনার তথ্য মুছে ফেলা হয় না।',
          ],
        },
        {
          heading: 'রিফান্ড',
          paragraphs: [
            'মাস বা বছরের মেয়াদ শুরু হয়ে গেলে সাবস্ক্রিপশনের টাকা ফেরত দেওয়া হয় না, তবে যে মেয়াদের টাকা দিয়েছেন তার শেষ পর্যন্ত পুরো সুবিধা পাবেন।',
            'ভুল করে দুইবার বা বেশি টাকা পাঠালে, বা অন্য দোকানের জন্য পাঠালে, ৭ দিনের মধ্যে TrxID সহ আমাদের জানান। অতিরিক্ত টাকা একই বিকাশ বা নগদ নম্বরে ফেরত দেওয়া হবে।',
            'আমরা সঞ্চয় চালানো বন্ধ করে দিলে বাৎসরিক পেমেন্টের বাকি থাকা পুরো মাসগুলোর টাকা ফেরত দেওয়া হবে।',
          ],
        },
        {
          heading: 'দায়সীমা',
          paragraphs: [
            'সঞ্চয় একটি ব্যবসায়িক টুল; এটি কর, আইনি বা হিসাবরক্ষণ পরামর্শ দেয় না। নিয়মিত হিসাব মিলিয়ে দেখুন এবং ব্যাকআপ ডাউনলোড করে রাখুন।',
            'সঞ্চয় সবসময় চালু ও নির্ভুল রাখতে আমরা চেষ্টা করি, তবে সেবাটি যেমন আছে তেমনই দেওয়া হয়; কখনো বিঘ্ন বা ভুল হবে না, এমন নিশ্চয়তা আমরা দিতে পারি না।',
            'আইন যতটা অনুমতি দেয় ততটা পর্যন্ত, লাভ, বিক্রি বা ব্যবসা হারানোর মতো পরোক্ষ ক্ষতির জন্য Hope Theory Labs দায়ী নয়, এবং কোনো দাবিতে আমাদের মোট দায় দাবির আগের ১২ মাসে আপনার দেওয়া সাবস্ক্রিপশন ফি-এর বেশি হবে না। আইন যে দায় সীমিত করতে দেয় না, এই শর্তাবলী তা সীমিত করে না।',
          ],
        },
        {
          heading: 'প্রযোজ্য আইন ও বিরোধ',
          paragraphs: [
            'এই শর্তাবলী বাংলাদেশের আইন অনুযায়ী পরিচালিত হবে। কোনো অভিযোগ থাকলে প্রথমে সাপোর্টে জানান; আমরা ৩০ দিনের মধ্যে আপনার সাথে মিটিয়ে নেওয়ার চেষ্টা করব। তা না হলে ঢাকার আদালতে বিরোধের নিষ্পত্তি হবে।',
          ],
        },
        {
          heading: 'অ্যাকাউন্ট বন্ধ',
          paragraphs: [
            'আপনি যেকোনো সময় ব্যবহার বন্ধ করতে পারেন। এই শর্ত ভাঙলে বা সেবার অপব্যবহার করলে আমরা অ্যাকাউন্ট স্থগিত করতে পারি; সম্ভব হলে আগে জানানো হবে এবং আপনার হিসাব ডাউনলোডের সুযোগ দেওয়া হবে।',
          ],
        },
        {
          heading: 'যোগাযোগ ও পরিবর্তন',
          paragraphs: [
            `সাহায্যের জন্য: ${SUPPORT_EMAIL} অথবা ${bnDigits(SUPPORT_PHONE)}। এই শর্তাবলী বদলালে নতুন তারিখ দেওয়া হবে, এবং বড় পরিবর্তন হলে অ্যাপ ব্যবহারের আগে নতুন সংস্করণ মেনে নিতে বলা হবে।`,
          ],
        },
      ],
    };
  }
  return {
    title: 'Terms of Service',
    sections: [
      {
        heading: 'These terms',
        paragraphs: [
          'By using Shonchoy you agree to these terms with Hope Theory Labs. If you use it for a business, you confirm that you are allowed to agree on that business’s behalf.',
        ],
      },
      {
        heading: 'The service',
        paragraphs: [
          'Shonchoy lets a shop owner record sales, payments, dues and stock. We may add, change or remove features to improve the service, and we will give notice before significant changes.',
        ],
      },
      {
        heading: 'Accounts and acceptable use',
        paragraphs: [
          'Use a Google account that is yours or that you are allowed to use, and keep it secure. Enter only data you have the right to keep. Do not try to get into other accounts, disrupt the service, or use it for anything unlawful.',
        ],
      },
      {
        heading: 'Your books are yours',
        paragraphs: [
          'The records you enter stay yours, and you can download them at any time. Hope Theory Labs owns the Shonchoy software, name and design; a subscription does not transfer ownership of the software. Shonchoy is not open-source software.',
        ],
      },
      {
        heading: 'Trial, prices and payment',
        paragraphs: [
          `A new shop can use Shonchoy free for 7 days. After that the price is ${monthly} a month or ${yearly} a year, unless the app shows a different price.`,
          `Pay by bKash or Nagad to ${SHONCHOY_SUBSCRIPTION_RECEIVE_NUMBER}, then send the transaction id (TrxID) and your shop name to ${SUPPORT_EMAIL} or ${SUPPORT_PHONE}. When online payment is available in the app, you can use that instead.`,
          'If the trial ends without payment, the account becomes view-only: you can see and download your existing books, but you cannot add new sales or records. If a subscription payment is late, you get 7 more days before the same rule applies. Paying restores full access. Your data is not deleted.',
        ],
      },
      {
        heading: 'Refunds',
        paragraphs: [
          'Subscription fees are not refunded once a month or year has started, but you keep full access until the end of the period you paid for.',
          'If you pay twice, pay too much, or pay for a shop that is not yours, tell us within 7 days with the TrxID and we will return the extra money to the same bKash or Nagad number.',
          'If we stop providing Shonchoy, we will refund the unused full months of any yearly payment.',
        ],
      },
      {
        heading: 'Limits',
        paragraphs: [
          'Shonchoy is a business tool; it does not give tax, legal or accounting advice. Check your books and download backups regularly.',
          'We work to keep Shonchoy available and accurate, but we provide it as it is and cannot promise that it will never be interrupted or contain errors.',
          'As far as the law allows, Hope Theory Labs is not liable for indirect losses such as lost profit, lost sales or lost business, and our total liability for any claim is limited to the subscription fees you paid in the 12 months before the claim. Nothing in these terms limits liability that the law does not allow us to limit.',
        ],
      },
      {
        heading: 'Law and disputes',
        paragraphs: [
          'These terms are governed by the laws of Bangladesh. If you have a complaint, contact support first; we will try to settle it with you within 30 days. If we cannot, the dispute will be settled in the courts of Dhaka.',
        ],
      },
      {
        heading: 'Closing an account',
        paragraphs: [
          'You can stop using Shonchoy at any time. We may suspend an account that breaks these terms or misuses the service; where we can, we will tell you first and give you a chance to download your books.',
        ],
      },
      {
        heading: 'Contact and changes',
        paragraphs: [
          `For help: ${SUPPORT_EMAIL} or ${SUPPORT_PHONE}. When these terms change they get a new date, and after a significant change you will be asked to accept the new version before you keep using the app.`,
        ],
      },
    ],
  };
}

/** Short points shown on the consent screen, before the full documents. */
export function consentSummary(locale: LegalLocale): string[] {
  if (locale === 'bn') {
    return [
      'আপনার হিসাব আপনার। যেকোনো সময় পুরো ব্যাকআপ ডাউনলোড করতে পারবেন।',
      'আমরা দোকান বা কাস্টমারের তথ্য বিক্রি করি না এবং বিজ্ঞাপনে ব্যবহার করি না।',
      'কাস্টমারের যে তথ্য আপনি লেখেন, তার দায়িত্ব আপনার।',
      '৭ দিনের ফ্রি ট্রায়াল। পেমেন্ট না হলে অ্যাকাউন্ট শুধু-দেখা হবে, তথ্য মুছবে না।',
    ];
  }
  return [
    'Your books are yours. You can download a full backup at any time.',
    'We do not sell shop or customer data or use it for advertising.',
    'You are responsible for the customer details you enter.',
    '7-day free trial. If payment lapses the account becomes view-only; nothing is deleted.',
  ];
}
