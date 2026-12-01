import {
  Body,
  Controller,
  Post,
  Get,
  Param,
  Delete,
  Patch,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiTags,
} from '@nestjs/swagger';
import { JwtGuard } from '../common/guards/jwt.guard';
import { CompanyService } from './company.service';
import {
  CreateCompanyDto,
  AddCompanyEmployeeDto,
  UpdateCompanyEmployeeRoleDto,
  UpdateCompanyEmployeePositionDto,
} from './dto/create-company.dto';

@ApiTags('company')
@ApiBearerAuth('bearerAuth')
@UseGuards(JwtGuard)
@Controller('companies')
export class CompanyController {
  constructor(private readonly service: CompanyService) {}

  // ====== СОЗДАНИЕ КОМПАНИИ ======
  @Post()
  async createCompany(@Body() dto: CreateCompanyDto, @Req() req: any) {
    const userId = req.user?.id; // беру id из токена
    return this.service.createCompany(dto, userId);
  }

  // ====== СОТРУДНИКИ ======
  // Права проверяются в сервисе по членству в компании (req.user из JWT).
  @Get(':id/employees')
  async listEmployees(@Param('id') companyId: string, @Req() req: any) {
    return this.service.listCompanyEmployees(companyId, req.user);
  }

  @Post(':id/employees')
  async addEmployee(
    @Param('id') companyId: string,
    @Body() dto: AddCompanyEmployeeDto,
    @Req() req: any,
  ) {
    return this.service.addEmployeeToCompany(companyId, dto, req.user);
  }

  @Delete('employees/:employeeId')
  async removeEmployee(@Param('employeeId') employeeId: string, @Req() req: any) {
    return this.service.removeEmployee(employeeId, req.user);
  }

  @Patch('employees/:employeeId/role')
  async updateRole(
    @Param('employeeId') employeeId: string,
    @Body() dto: UpdateCompanyEmployeeRoleDto,
    @Req() req: any,
  ) {
    return this.service.updateEmployeeRole(employeeId, dto, req.user);
  }

  @Patch('employees/:employeeId/position')
  async updatePosition(
    @Param('employeeId') employeeId: string,
    @Body() dto: UpdateCompanyEmployeePositionDto,
    @Req() req: any,
  ) {
    return this.service.updateEmployeePosition(employeeId, dto, req.user);
  }
}
