import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DatabaseService } from '../database/database.service';

type DbRow = Record<string, unknown>;
type LinkKind = 'physical' | 'logical';
type LinkMedium = 'ethernet' | 'fiber' | 'wireless' | 'logical' | 'unknown';

const text = (value: unknown): string => value === null || value === undefined ? '' : String(value);
const nullableNumber = (value: unknown): number | null => value === null || value === undefined || value === '' ? null : Number(value);

const LINK_KINDS: readonly LinkKind[] = ['physical', 'logical'];
const LINK_MEDIA: readonly LinkMedium[] = ['ethernet', 'fiber', 'wireless', 'logical', 'unknown'];

@Injectable()
export class TopologyService {
  constructor(private readonly db: DatabaseService) {}

  /**
   * One bounded read model for the topology canvas.
   *
   * This endpoint never contacts a router, switch, NVR or endpoint. It returns
   * only the latest observations that the existing inventory/monitoring/
   * Switch Manager/Cameras workflows have already persisted.
   */
  getTopology() {
    const branches = this.db.connection
      .prepare('SELECT id, name, warehouse_id FROM branches ORDER BY name COLLATE NOCASE')
      .all() as DbRow[];

    const devices = this.db.connection.prepare(`
      SELECT d.id, d.branch_id, d.parent_device_id, d.device_type, d.name, d.hostname,
             d.vendor, d.model, d.management_ip, d.mac_address, d.management_vlan,
             d.location, d.status, d.notes, d.updated_at,
             m.result AS monitor_result, m.latency_ms, m.checked_at AS last_checked_at,
             m.detail AS monitor_detail
        FROM devices d
        LEFT JOIN monitoring_checks m ON m.device_id = d.id
       ORDER BY d.branch_id, d.device_type, d.name COLLATE NOCASE
    `).all() as DbRow[];

    const interfaces = this.db.connection.prepare(`
      SELECT device_id, interface_name, port_index, description,
             admin_status, oper_status, vlan_id, speed_mbps, duplex,
             switchport_mode, native_vlan_id, allowed_vlans, voice_vlan_id,
             err_disabled, err_disabled_reason, poe_supported, poe_enabled,
             poe_power_mw, neighbor_name, neighbor_port, neighbor_platform,
             neighbor_address, neighbor_protocol, observation_source, updated_at
        FROM switch_interfaces
       ORDER BY device_id, port_index, interface_name
    `).all() as DbRow[];

    const addresses = this.db.connection.prepare(`
      SELECT device_id, interface_name, mac, ip_address, vlan_id, method,
             source, label, last_seen_at, captured_at
        FROM switch_ip_bindings
       ORDER BY device_id, interface_name, last_seen_at DESC
    `).all() as DbRow[];

    const macEntries = this.db.connection.prepare(`
      SELECT device_id, mac, vlan_id, interface_name, entry_type, source,
             first_seen_at, last_seen_at, captured_at
        FROM switch_mac_entries
       ORDER BY device_id, interface_name, mac
    `).all() as DbRow[];

    const vlans = this.db.connection.prepare(`
      SELECT device_id, vlan_id, name, status, updated_at
        FROM switch_vlans
       ORDER BY device_id, vlan_id
    `).all() as DbRow[];

    const cameras = this.db.connection.prepare(`
      SELECT c.id, c.device_id, d.branch_id, c.channel_id, c.name, c.ip,
             c.management_port, c.state, c.detect_result, c.source_input_port,
             c.listed_by, c.first_seen_at, c.last_checked_at
        FROM cameras c
        JOIN devices d ON d.id = c.device_id
       ORDER BY d.branch_id, d.name COLLATE NOCASE, CAST(c.channel_id AS INTEGER)
    `).all() as DbRow[];

    const manualLinks = this.db.connection.prepare(`
      SELECT id, branch_id, source_device_id, target_device_id,
             source_interface, target_interface, link_kind, medium, notes,
             created_by_user_id, created_at, updated_at
        FROM topology_links
       ORDER BY branch_id, created_at, id
    `).all() as DbRow[];

    const byBranch = branches.map((branch) => {
      const branchId = text(branch.id);
      return {
        id: branchId,
        name: text(branch.name),
        warehouseId: text(branch.warehouse_id),
        devices: devices.filter((row) => text(row.branch_id) === branchId).map((row) => ({
          id: text(row.id),
          parentDeviceId: text(row.parent_device_id) || null,
          deviceType: text(row.device_type),
          name: text(row.name),
          hostname: text(row.hostname),
          vendor: text(row.vendor),
          model: text(row.model),
          managementIp: text(row.management_ip),
          macAddress: text(row.mac_address),
          managementVlan: nullableNumber(row.management_vlan),
          location: text(row.location),
          status: text(row.status) || 'unknown',
          notes: text(row.notes),
          updatedAt: text(row.updated_at),
          monitorResult: text(row.monitor_result) || null,
          latencyMs: nullableNumber(row.latency_ms),
          lastCheckedAt: text(row.last_checked_at) || null,
          monitorDetail: text(row.monitor_detail),
        })),
        interfaces: interfaces.filter((row) => devices.some(
          (device) => text(device.id) === text(row.device_id) && text(device.branch_id) === branchId,
        )).map((row) => ({
          deviceId: text(row.device_id),
          interfaceName: text(row.interface_name),
          portIndex: Number(row.port_index),
          description: text(row.description),
          adminStatus: text(row.admin_status) || 'unknown',
          operStatus: text(row.oper_status) || 'unknown',
          vlanId: nullableNumber(row.vlan_id),
          speedMbps: nullableNumber(row.speed_mbps),
          duplex: text(row.duplex),
          switchportMode: text(row.switchport_mode) || 'unknown',
          nativeVlanId: nullableNumber(row.native_vlan_id),
          allowedVlans: text(row.allowed_vlans),
          voiceVlanId: nullableNumber(row.voice_vlan_id),
          errDisabled: Number(row.err_disabled) === 1,
          errDisabledReason: text(row.err_disabled_reason),
          poeSupported: Number(row.poe_supported) === 1,
          poeEnabled: Number(row.poe_enabled) === 1,
          poePowerMw: nullableNumber(row.poe_power_mw),
          neighborName: text(row.neighbor_name),
          neighborPort: text(row.neighbor_port),
          neighborPlatform: text(row.neighbor_platform),
          neighborAddress: text(row.neighbor_address),
          neighborProtocol: text(row.neighbor_protocol),
          observationSource: text(row.observation_source) || 'unknown',
          updatedAt: text(row.updated_at),
        })),
        addresses: addresses.filter((row) => devices.some(
          (device) => text(device.id) === text(row.device_id) && text(device.branch_id) === branchId,
        )).map((row) => ({
          deviceId: text(row.device_id),
          interfaceName: text(row.interface_name),
          mac: text(row.mac),
          ip: text(row.ip_address),
          vlanId: nullableNumber(row.vlan_id),
          method: text(row.method),
          source: text(row.source) || text(row.method),
          label: text(row.label),
          lastSeenAt: text(row.last_seen_at),
          capturedAt: text(row.captured_at),
        })),
        macEntries: macEntries.filter((row) => devices.some(
          (device) => text(device.id) === text(row.device_id) && text(device.branch_id) === branchId,
        )).map((row) => ({
          deviceId: text(row.device_id),
          mac: text(row.mac),
          vlanId: nullableNumber(row.vlan_id),
          interfaceName: text(row.interface_name),
          entryType: text(row.entry_type),
          source: text(row.source),
          firstSeenAt: text(row.first_seen_at),
          lastSeenAt: text(row.last_seen_at),
          capturedAt: text(row.captured_at),
        })),
        vlans: vlans.filter((row) => devices.some(
          (device) => text(device.id) === text(row.device_id) && text(device.branch_id) === branchId,
        )).map((row) => ({
          deviceId: text(row.device_id),
          vlanId: Number(row.vlan_id),
          name: text(row.name),
          status: text(row.status),
          updatedAt: text(row.updated_at),
        })),
        cameras: cameras.filter((row) => text(row.branch_id) === branchId).map((row) => ({
          id: text(row.id),
          nvrDeviceId: text(row.device_id),
          channelId: text(row.channel_id),
          name: text(row.name),
          ip: text(row.ip),
          managementPort: text(row.management_port),
          state: text(row.state) || 'unknown',
          detectResult: text(row.detect_result),
          sourceInputPort: text(row.source_input_port),
          listedBy: text(row.listed_by),
          firstSeenAt: text(row.first_seen_at),
          lastCheckedAt: text(row.last_checked_at) || null,
        })),
        manualLinks: manualLinks.filter((row) => text(row.branch_id) === branchId).map((row) => ({
          id: text(row.id),
          sourceDeviceId: text(row.source_device_id),
          targetDeviceId: text(row.target_device_id),
          sourceInterface: text(row.source_interface),
          targetInterface: text(row.target_interface),
          linkKind: text(row.link_kind) as LinkKind,
          medium: text(row.medium) as LinkMedium,
          notes: text(row.notes),
          createdAt: text(row.created_at),
          updatedAt: text(row.updated_at),
        })),
      };
    });

    return { generatedAt: new Date().toISOString(), branches: byBranch };
  }

  createLink(input: Record<string, unknown>, actorId: string) {
    const sourceDeviceId = this.requiredText(input.sourceDeviceId, 'sourceDeviceId', 80);
    const targetDeviceId = this.requiredText(input.targetDeviceId, 'targetDeviceId', 80);
    if (sourceDeviceId === targetDeviceId) {
      throw new BadRequestException('A device cannot be connected to itself.');
    }

    const sourceInterface = this.optionalText(input.sourceInterface, 'sourceInterface', 120);
    const targetInterface = this.optionalText(input.targetInterface, 'targetInterface', 120);
    const notes = this.optionalText(input.notes, 'notes', 500);
    const linkKind = String(input.linkKind ?? 'physical') as LinkKind;
    const medium = String(input.medium ?? (linkKind === 'logical' ? 'logical' : 'ethernet')) as LinkMedium;

    if (!LINK_KINDS.includes(linkKind)) throw new BadRequestException('linkKind must be physical or logical.');
    if (!LINK_MEDIA.includes(medium)) throw new BadRequestException('Unsupported connection medium.');
    if ((linkKind === 'logical') !== (medium === 'logical')) {
      throw new BadRequestException('Logical links must use the logical medium; physical links need a physical medium.');
    }

    const source = this.db.connection.prepare(
      'SELECT id, branch_id, name FROM devices WHERE id = ?',
    ).get(sourceDeviceId) as DbRow | undefined;
    const target = this.db.connection.prepare(
      'SELECT id, branch_id, name FROM devices WHERE id = ?',
    ).get(targetDeviceId) as DbRow | undefined;
    if (!source) throw new NotFoundException('The first device is not registered.');
    if (!target) throw new NotFoundException('The second device is not registered.');
    if (text(source.branch_id) !== text(target.branch_id)) {
      throw new BadRequestException('Connections can only be recorded between devices in the same branch.');
    }

    const duplicate = this.db.connection.prepare(`
      SELECT id FROM topology_links
       WHERE branch_id = ?
         AND (
           (source_device_id = ? AND target_device_id = ? AND source_interface = ? AND target_interface = ?)
           OR
           (source_device_id = ? AND target_device_id = ? AND source_interface = ? AND target_interface = ?)
         )
       LIMIT 1
    `).get(
      text(source.branch_id),
      sourceDeviceId, targetDeviceId, sourceInterface, targetInterface,
      targetDeviceId, sourceDeviceId, targetInterface, sourceInterface,
    ) as DbRow | undefined;
    if (duplicate) throw new ConflictException('This device-to-device connection is already recorded.');

    const id = randomUUID();
    this.db.connection.transaction(() => {
      this.db.connection.prepare(`
        INSERT INTO topology_links
          (id, branch_id, source_device_id, target_device_id, source_interface, target_interface,
           link_kind, medium, notes, created_by_user_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        id, text(source.branch_id), sourceDeviceId, targetDeviceId, sourceInterface,
        targetInterface, linkKind, medium, notes, actorId || null,
      );
      this.audit(actorId, 'topology.link_created', id, {
        sourceDeviceId, sourceDeviceName: text(source.name), sourceInterface,
        targetDeviceId, targetDeviceName: text(target.name), targetInterface, linkKind, medium,
      });
    })();

    return this.getManualLink(id);
  }

  deleteLink(idValue: string, actorId: string) {
    const id = this.requiredText(idValue, 'id', 80);
    const current = this.getManualLink(id);
    this.db.connection.transaction(() => {
      this.db.connection.prepare('DELETE FROM topology_links WHERE id = ?').run(id);
      this.audit(actorId, 'topology.link_deleted', id, current);
    })();
    return { success: true };
  }

  private getManualLink(id: string) {
    const row = this.db.connection.prepare(`
      SELECT id, branch_id, source_device_id, target_device_id, source_interface,
             target_interface, link_kind, medium, notes, created_at, updated_at
        FROM topology_links WHERE id = ?
    `).get(id) as DbRow | undefined;
    if (!row) throw new NotFoundException('The recorded connection was not found.');
    return {
      id: text(row.id),
      branchId: text(row.branch_id),
      sourceDeviceId: text(row.source_device_id),
      targetDeviceId: text(row.target_device_id),
      sourceInterface: text(row.source_interface),
      targetInterface: text(row.target_interface),
      linkKind: text(row.link_kind) as LinkKind,
      medium: text(row.medium) as LinkMedium,
      notes: text(row.notes),
      createdAt: text(row.created_at),
      updatedAt: text(row.updated_at),
    };
  }

  private requiredText(value: unknown, field: string, maxLength: number): string {
    if (typeof value !== 'string' || !value.trim()) {
      throw new BadRequestException(field + ' is required.');
    }
    const result = value.trim();
    if (result.length > maxLength) throw new BadRequestException(field + ' is too long.');
    return result;
  }

  private optionalText(value: unknown, field: string, maxLength: number): string {
    if (value === undefined || value === null) return '';
    if (typeof value !== 'string') throw new BadRequestException(field + ' must be a string.');
    const result = value.trim();
    if (result.length > maxLength) throw new BadRequestException(field + ' is too long.');
    return result;
  }

  private audit(actorId: string, action: string, entityId: string, details: Record<string, unknown>): void {
    this.db.connection.prepare(`
      INSERT INTO audit_events (id, actor_user_id, action, entity_type, entity_id, details_json)
      VALUES (?, ?, ?, 'topology_link', ?, ?)
    `).run(randomUUID(), actorId || null, action, entityId, JSON.stringify(details));
  }
}
