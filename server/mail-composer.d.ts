declare module 'nodemailer/lib/mail-composer/index.js' {
  import type Mail from 'nodemailer/lib/mailer';
  export default class MailComposer {
    constructor(mail: Mail.Options);
    compile(): { build(callback: (err: Error | null, message: Buffer) => void): void };
  }
}
