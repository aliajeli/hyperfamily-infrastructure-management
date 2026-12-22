import { Body, Controller, Delete, Get, Param, Post, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { SessionGuard } from '../auth/session.guard';
import { parseInputObject } from '../common/input-validation';
import { CalendarService } from './calendar.service';

@Controller('api/v1/calendar')
@UseGuards(SessionGuard)
export class CalendarController {
  constructor(private readonly calendar: CalendarService) {}
  private actor(req: Request) { return (req as Request & { user: { id: string } }).user.id; }

  @Get('events') listEvents() { return this.calendar.listEvents(); }
  @Post('events') createEvent(@Body() body: unknown, @Req() req: Request) {
    return this.calendar.createEvent(
      parseInputObject(body, ['title','description','jalaliDate','startsAtUtc','isAllDay','reminderMinutes'], ['title','jalaliDate','startsAtUtc']),
      this.actor(req),
    );
  }
  @Delete('events/:id') deleteEvent(@Param('id') id: string) { return this.calendar.deleteEvent(id); }
  @Post('events/:id/acknowledge') acknowledge(@Param('id') id: string) { return this.calendar.acknowledgeNotification(id); }
}
