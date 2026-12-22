import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DatabaseService } from '../database/database.service';

const REMINDERS = [0, 5, 10, 15, 30, 60];
const DATE_PATTERN = /^1[34][0-9]{2}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$/;

@Injectable()
export class CalendarService {
  constructor(private readonly db: DatabaseService) {}

  listEvents() {
    return this.db.connection.prepare(`
      SELECT id,title,description,jalali_date AS jalaliDate,starts_at_utc AS startsAtUtc,
        is_all_day AS isAllDay,reminder_minutes AS reminderMinutes,
        notification_sent_at AS notificationSentAt,created_at AS createdAt
      FROM calendar_events
      WHERE starts_at_utc >= datetime('now','-30 days')
      ORDER BY starts_at_utc ASC
      LIMIT 500
    `).all();
  }

  createEvent(input: Record<string, unknown>, actor: string) {
    const title = String(input.title ?? '').trim();
    const description = String(input.description ?? '').trim();
    const jalaliDate = String(input.jalaliDate ?? '');
    const startsAtUtc = String(input.startsAtUtc ?? '');
    const isAllDay = input.isAllDay === true;
    const reminderMinutes = Number(input.reminderMinutes ?? 0);
    if (!title || title.length > 160) throw new BadRequestException('Event title must contain 1 to 160 characters.');
    if (description.length > 2000) throw new BadRequestException('Event description is too long.');
    if (!DATE_PATTERN.test(jalaliDate)) throw new BadRequestException('A valid Jalali date is required.');
    if (!Number.isFinite(Date.parse(startsAtUtc)) || !/^\d{4}-\d{2}-\d{2}T/.test(startsAtUtc)) {
      throw new BadRequestException('A valid event date and time is required.');
    }
    if (!REMINDERS.includes(reminderMinutes)) throw new BadRequestException('Unsupported reminder interval.');
    const id = randomUUID();
    this.db.connection.prepare(`
      INSERT INTO calendar_events(id,title,description,jalali_date,starts_at_utc,is_all_day,reminder_minutes,created_by)
      VALUES(?,?,?,?,?,?,?,?)
    `).run(id,title,description,jalaliDate, new Date(startsAtUtc).toISOString(), isAllDay ? 1 : 0, reminderMinutes, actor);
    return this.getEvent(id);
  }

  deleteEvent(id: string) {
    const result = this.db.connection.prepare('DELETE FROM calendar_events WHERE id=?').run(id);
    if (!result.changes) throw new NotFoundException('Calendar event not found.');
    return { success: true };
  }

  acknowledgeNotification(id: string) {
    const result = this.db.connection.prepare(`
      UPDATE calendar_events SET notification_sent_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
      WHERE id=? AND notification_sent_at IS NULL
    `).run(id);
    return { acknowledged: result.changes > 0 };
  }

  private getEvent(id: string) {
    const event = this.db.connection.prepare(`
      SELECT id,title,description,jalali_date AS jalaliDate,starts_at_utc AS startsAtUtc,
        is_all_day AS isAllDay,reminder_minutes AS reminderMinutes,
        notification_sent_at AS notificationSentAt,created_at AS createdAt
      FROM calendar_events WHERE id=?
    `).get(id);
    if (!event) throw new NotFoundException('Calendar event not found.');
    return event;
  }
}
