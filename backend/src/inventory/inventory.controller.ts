import { Body, Controller, Delete, Get, Param, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { SessionGuard } from '../auth/session.guard';
import { InventoryService } from './inventory.service';
import { InventoryMutationService } from './inventory.mutations';

@Controller('api/v1')
@UseGuards(SessionGuard)
export class InventoryController {
  constructor(private readonly inventory:InventoryService,private readonly mutations:InventoryMutationService) {}
  private actor(request:Request) { return (request as Request & {user:{id:string}}).user.id; }

  @Get('branches') branches() { return this.inventory.listBranches(); }
  @Get('branches/:id') branch(@Param('id') id:string) { return this.inventory.getBranch(id); }
  @Post('branches') createBranch(@Body() body:Record<string,unknown>,@Req() req:Request) { return this.inventory.createBranch(body,this.actor(req)); }
  @Patch('branches/:id') updateBranch(@Param('id') id:string,@Body() body:Record<string,unknown>,@Req() req:Request) { return this.inventory.updateBranch(id,body,this.actor(req)); }
  @Delete('branches/:id') deleteBranch(@Param('id') id:string,@Req() req:Request) { return this.inventory.deleteBranch(id,this.actor(req)); }

  @Get('devices') devices(@Query('branchId') branchId?:string,@Query('type') type?:string) { return this.inventory.listDevices(branchId,type); }
  @Post('devices') createDevice(@Body() body:Record<string,unknown>,@Req() req:Request) { return this.inventory.createDevice(body,this.actor(req)); }
  @Patch('devices/:id') updateDevice(@Param('id') id:string,@Body() body:Record<string,unknown>,@Req() req:Request) { return this.mutations.updateDevice(id,body,this.actor(req)); }
  @Delete('devices/:id') deleteDevice(@Param('id') id:string,@Req() req:Request) { return this.mutations.deleteDevice(id,this.actor(req)); }

  @Get('devices/:id/ports') ports(@Param('id') id:string) { return this.inventory.listPorts(id); }
  @Post('devices/:id/ports') createPort(@Param('id') id:string,@Body() body:Record<string,unknown>,@Req() req:Request) { return this.inventory.createPort(id,body,this.actor(req)); }
  @Patch('devices/:id/ports/:portId') updatePort(@Param('id') id:string,@Param('portId') portId:string,@Body() body:Record<string,unknown>,@Req() req:Request) { return this.mutations.updatePort(id,portId,body,this.actor(req)); }
  @Delete('devices/:id/ports/:portId') deletePort(@Param('id') id:string,@Param('portId') portId:string,@Req() req:Request) { return this.mutations.deletePort(id,portId,this.actor(req)); }
}
