# API Usage — mobile-bff-hrm

Ce projet a été généré comme consommateur du Kernel Yowyob.

## Configuration requise

| Variable | Rôle |
| --- | --- |
| KERNEL_BASE_URL / NEXT_PUBLIC_API_URL / EXPO_PUBLIC_API_URL | URL publique du Kernel ou du backend proxy. |
| KERNEL_CLIENT_ID / NEXT_PUBLIC_KERNEL_CLIENT_ID / EXPO_PUBLIC_KERNEL_CLIENT_ID | Identifiant ClientApplication. |
| KERNEL_API_KEY | Secret serveur uniquement. Ne jamais exposer côté navigateur ou mobile. |
| KERNEL_TENANT_ID / NEXT_PUBLIC_KERNEL_TENANT_ID / EXPO_PUBLIC_KERNEL_TENANT_ID | Tenant cible. |


## Cores du noyau consommés

| Service | Module | Préfixe du client | Droit demandé | Endpoints |
| --- | --- | --- | --- | --- |
| hrm | RT-comops-hrm-core | `/api/v1/hrm` | `HRM` | 163 |
| payroll | RT-comops-payroll-core | `/api/v1/payroll` | `PAYROLL` | 65 |
| auth | RT-comops-auth-core | `/api/auth` | socle (aucun droit) | 54 |
| organization | RT-comops-organization-core | `/api/organizations` | `ORGANIZATION` | 93 |
| file | RT-comops-file-core | `/api/files` | socle (aucun droit) | 19 |
| administration | RT-comops-administration-core | `/api/administration` | socle (aucun droit) | 46 |

Un droit « socle » n'est pas demandé : tout backend authentifié appelle ces endpoints.
Les clients générés acceptent un chemin relatif au préfixe (`/items`) ou un chemin complet
copié depuis la liste ci-dessous (`/api/...`).

## Endpoints par core

Extraits des contrôleurs du noyau (commit `3f59d46aa3ee`).

### HRM (hrm)
- `POST /api/v1/hrm/applications`
- `GET /api/v1/hrm/applications/{applicationId}/interviews`
- `GET /api/v1/hrm/applications/{id}`
- `POST /api/v1/hrm/applications/{id}/convert-to-employee`
- `PUT /api/v1/hrm/applications/{id}/hire`
- `PUT /api/v1/hrm/applications/{id}/interview`
- `PUT /api/v1/hrm/applications/{id}/offer`
- `PUT /api/v1/hrm/applications/{id}/reject`
- `PUT /api/v1/hrm/applications/{id}/shortlist`
- `GET /api/v1/hrm/declarations`
- `POST /api/v1/hrm/declarations`
- `GET /api/v1/hrm/declarations/{id}`
- `PUT /api/v1/hrm/declarations/{id}/acknowledge`
- `PUT /api/v1/hrm/declarations/{id}/generate`
- `PUT /api/v1/hrm/declarations/{id}/submit`
- `GET /api/v1/hrm/employees`
- `POST /api/v1/hrm/employees`
- `GET /api/v1/hrm/employees/{employeeId}`
- `PUT /api/v1/hrm/employees/{employeeId}`
- `GET /api/v1/hrm/employees/{employeeId}/contracts`
- `POST /api/v1/hrm/employees/{employeeId}/contracts`
- `GET /api/v1/hrm/employees/{employeeId}/contracts/{contractId}`
- `PUT /api/v1/hrm/employees/{employeeId}/contracts/{contractId}`
- `POST /api/v1/hrm/employees/{employeeId}/contracts/{contractId}/renew`
- `PUT /api/v1/hrm/employees/{employeeId}/contracts/{contractId}/terminate`
- `GET /api/v1/hrm/employees/{employeeId}/dependents`
- `POST /api/v1/hrm/employees/{employeeId}/dependents`
- `GET /api/v1/hrm/employees/{employeeId}/emergency-contacts`
- `POST /api/v1/hrm/employees/{employeeId}/emergency-contacts`
- `DELETE /api/v1/hrm/employees/{employeeId}/emergency-contacts/{contactId}`
- `PATCH /api/v1/hrm/employees/{employeeId}/emergency-contacts/{contactId}`
- `GET /api/v1/hrm/employees/{employeeId}/leave-balances`
- `GET /api/v1/hrm/employees/{employeeId}/personal-info`
- `PUT /api/v1/hrm/employees/{employeeId}/personal-info`
- `PUT /api/v1/hrm/employees/{employeeId}/photo`
- `GET /api/v1/hrm/employees/{employeeId}/profile`
- `PUT /api/v1/hrm/employees/{employeeId}/reactivate`
- `PUT /api/v1/hrm/employees/{employeeId}/suspend`
- `PUT /api/v1/hrm/employees/{employeeId}/terminate`
- `GET /api/v1/hrm/employees/{employeeId}/timeline`
- `GET /api/v1/hrm/employees/check-cnps`
- `POST /api/v1/hrm/employees/me/emergency-contacts`
- `DELETE /api/v1/hrm/employees/me/emergency-contacts/{contactId}`
- `PATCH /api/v1/hrm/employees/me/emergency-contacts/{contactId}`
- `PUT /api/v1/hrm/employees/me/personal-info`
- `PUT /api/v1/hrm/employees/me/photo`
- `GET /api/v1/hrm/expenses`
- `POST /api/v1/hrm/expenses`
- `GET /api/v1/hrm/expenses/{id}`
- `PUT /api/v1/hrm/expenses/{id}/approve`
- `GET /api/v1/hrm/expenses/{id}/lines`
- `POST /api/v1/hrm/expenses/{id}/lines`
- `PUT /api/v1/hrm/expenses/{id}/reimburse`
- `PUT /api/v1/hrm/expenses/{id}/reject`
- `PUT /api/v1/hrm/expenses/{id}/submit`
- `POST /api/v1/hrm/interviews`
- `PUT /api/v1/hrm/interviews/{id}/complete`
- `GET /api/v1/hrm/job-offers`
- `POST /api/v1/hrm/job-offers`
- `GET /api/v1/hrm/job-offers/{id}`
- `PUT /api/v1/hrm/job-offers/{id}/close`
- `PUT /api/v1/hrm/job-offers/{id}/publish`
- `GET /api/v1/hrm/job-offers/{jobOfferId}/applications`
- `GET /api/v1/hrm/kpi`
- `POST /api/v1/hrm/kpi`
- `GET /api/v1/hrm/kpi/{id}`
- `GET /api/v1/hrm/leaves`
- `POST /api/v1/hrm/leaves`
- `GET /api/v1/hrm/leaves/{leaveRequestId}`
- `PUT /api/v1/hrm/leaves/{leaveRequestId}/approve`
- `PUT /api/v1/hrm/leaves/{leaveRequestId}/cancel`
- `PUT /api/v1/hrm/leaves/{leaveRequestId}/reject`
- `POST /api/v1/hrm/leaves/accrual/run`
- `GET /api/v1/hrm/leaves/employee/{employeeId}`
- `GET /api/v1/hrm/leaves/pending`
- `GET /api/v1/hrm/loan-advances`
- `POST /api/v1/hrm/loan-advances`
- `GET /api/v1/hrm/loan-advances/{loanAdvanceId}`
- `PUT /api/v1/hrm/loan-advances/{loanAdvanceId}/approve`
- `PUT /api/v1/hrm/loan-advances/{loanAdvanceId}/reject`
- `GET /api/v1/hrm/loan-advances/{loanAdvanceId}/repayments`
- `GET /api/v1/hrm/loan-advances/employee/{employeeId}`
- `GET /api/v1/hrm/loan-advances/mine`
- `POST /api/v1/hrm/loan-advances/mine`
- `GET /api/v1/hrm/loan-advances/mine/{loanAdvanceId}/repayments`
- `GET /api/v1/hrm/medical/activity-report`
- `GET /api/v1/hrm/medical/certificates`
- `POST /api/v1/hrm/medical/certificates`
- `GET /api/v1/hrm/medical/certificates/{id}`
- `GET /api/v1/hrm/medical/convocations`
- `POST /api/v1/hrm/medical/convocations`
- `POST /api/v1/hrm/medical/convocations/{id}/cancel`
- `POST /api/v1/hrm/medical/convocations/{id}/honor`
- `GET /api/v1/hrm/medical/employees/{employeeId}/certificates`
- `GET /api/v1/hrm/medical/employees/{employeeId}/visits`
- `GET /api/v1/hrm/medical/fitness`
- `POST /api/v1/hrm/medical/me/certificates`
- `GET /api/v1/hrm/medical/visits`
- `POST /api/v1/hrm/medical/visits`
- `GET /api/v1/hrm/medical/visits/{id}`
- `GET /api/v1/hrm/medical/visits/{id}/fitness-certificate`
- `GET /api/v1/hrm/mission-orders`
- `POST /api/v1/hrm/mission-orders`
- `GET /api/v1/hrm/mission-orders/{id}`
- `PUT /api/v1/hrm/mission-orders/{id}/accept`
- `POST /api/v1/hrm/mission-orders/{id}/amend`
- `PUT /api/v1/hrm/mission-orders/{id}/cancel`
- `PUT /api/v1/hrm/mission-orders/{id}/complete`
- `PUT /api/v1/hrm/mission-orders/{id}/decline`
- `PUT /api/v1/hrm/mission-orders/{id}/issue`
- `PUT /api/v1/hrm/mission-orders/{id}/start`
- `GET /api/v1/hrm/mission-orders/declined`
- `GET /api/v1/hrm/mission-orders/pending-acceptance`
- `POST /api/v1/hrm/onboarding-tasks`
- `PUT /api/v1/hrm/onboarding-tasks/{id}/complete`
- `PUT /api/v1/hrm/onboarding-tasks/{id}/start`
- `GET /api/v1/hrm/onboarding-tasks/employee/{employeeId}`
- `GET /api/v1/hrm/reviews`
- `POST /api/v1/hrm/reviews`
- `GET /api/v1/hrm/reviews/{reviewId}`
- `PUT /api/v1/hrm/reviews/{reviewId}/acknowledge`
- `PUT /api/v1/hrm/reviews/{reviewId}/finalize`
- `GET /api/v1/hrm/reviews/{reviewId}/objectives`
- `POST /api/v1/hrm/reviews/{reviewId}/objectives`
- `PUT /api/v1/hrm/reviews/{reviewId}/submit`
- `GET /api/v1/hrm/reviews/employee/{employeeId}`
- `PUT /api/v1/hrm/reviews/me/{reviewId}/acknowledge`
- `PUT /api/v1/hrm/reviews/objectives/{objectiveId}/evaluate`
- `GET /api/v1/hrm/skills`
- `POST /api/v1/hrm/skills`
- `GET /api/v1/hrm/skills/{id}`
- `GET /api/v1/hrm/skills/{skillId}/employee-skills`
- `GET /api/v1/hrm/skills/employee-skills`
- `POST /api/v1/hrm/skills/employee-skills`
- `GET /api/v1/hrm/skills/employees/{employeeId}/skills`
- `GET /api/v1/hrm/timesheets`
- `POST /api/v1/hrm/timesheets`
- `GET /api/v1/hrm/timesheets/{timesheetId}`
- `PUT /api/v1/hrm/timesheets/{timesheetId}/reject`
- `PUT /api/v1/hrm/timesheets/{timesheetId}/submit`
- `PUT /api/v1/hrm/timesheets/{timesheetId}/validate`
- `GET /api/v1/hrm/timesheets/employee/{employeeId}`
- `GET /api/v1/hrm/training-budgets`
- `POST /api/v1/hrm/training-budgets`
- `GET /api/v1/hrm/training-budgets/{id}`
- `PUT /api/v1/hrm/training-budgets/{id}/engage`
- `PUT /api/v1/hrm/training-budgets/{id}/realiser`
- `GET /api/v1/hrm/trainings`
- `POST /api/v1/hrm/trainings`
- `GET /api/v1/hrm/trainings/{trainingId}`
- `PUT /api/v1/hrm/trainings/{trainingId}/cancel`
- `PUT /api/v1/hrm/trainings/{trainingId}/complete`
- `GET /api/v1/hrm/trainings/{trainingId}/enrollments`
- `POST /api/v1/hrm/trainings/{trainingId}/enrollments`
- `PUT /api/v1/hrm/trainings/{trainingId}/start`
- `PUT /api/v1/hrm/trainings/enrollments/{enrollmentId}/cancel`
- `PUT /api/v1/hrm/trainings/enrollments/{enrollmentId}/complete`
- `GET /api/v1/hrm/trainings/enrollments/employee/{employeeId}`
- `GET /api/v1/hrm/trainings/requests`
- `POST /api/v1/hrm/trainings/requests`
- `PUT /api/v1/hrm/trainings/requests/{requestId}/approve`
- `PUT /api/v1/hrm/trainings/requests/{requestId}/cancel`
- `PUT /api/v1/hrm/trainings/requests/{requestId}/reject`

### Payroll (payroll)
- `GET /api/v1/payroll/declarations`
- `GET /api/v1/payroll/declarations/csv`
- `GET /api/v1/payroll/documents`
- `GET /api/v1/payroll/documents/{id}`
- `GET /api/v1/payroll/documents/{id}/verify`
- `POST /api/v1/payroll/documents/final-settlement`
- `POST /api/v1/payroll/documents/payslip`
- `POST /api/v1/payroll/documents/work-certificate`
- `GET /api/v1/payroll/employees`
- `POST /api/v1/payroll/employees`
- `GET /api/v1/payroll/employees/{payrollEmployeeId}`
- `PUT /api/v1/payroll/employees/{payrollEmployeeId}`
- `PUT /api/v1/payroll/employees/{payrollEmployeeId}/deactivate`
- `GET /api/v1/payroll/employees/data-source`
- `PUT /api/v1/payroll/employees/data-source`
- `POST /api/v1/payroll/employees/import`
- `GET /api/v1/payroll/employees/template`
- `POST /api/v1/payroll/entries/{payrollEntryId}/payment-callback`
- `GET /api/v1/payroll/entries/{payrollEntryId}/payslip`
- `GET /api/v1/payroll/final-settlements`
- `POST /api/v1/payroll/final-settlements`
- `GET /api/v1/payroll/final-settlements/{id}`
- `PUT /api/v1/payroll/final-settlements/{id}/pay`
- `GET /api/v1/payroll/garnishments`
- `POST /api/v1/payroll/garnishments`
- `DELETE /api/v1/payroll/garnishments/{id}`
- `GET /api/v1/payroll/garnishments/{id}`
- `PUT /api/v1/payroll/garnishments/{id}/resume`
- `PUT /api/v1/payroll/garnishments/{id}/suspend`
- `GET /api/v1/payroll/lookup-tables`
- `POST /api/v1/payroll/lookup-tables`
- `DELETE /api/v1/payroll/lookup-tables/{id}`
- `GET /api/v1/payroll/lookup-tables/{id}`
- `PUT /api/v1/payroll/lookup-tables/{id}/activate`
- `GET /api/v1/payroll/my-entries`
- `GET /api/v1/payroll/my-entries/{entryId}/payslip`
- `POST /api/v1/payroll/my-entries/{entryId}/payslip`
- `GET /api/v1/payroll/onboarding/manifest`
- `GET /api/v1/payroll/pay-elements`
- `POST /api/v1/payroll/pay-elements`
- `DELETE /api/v1/payroll/pay-elements/{id}`
- `GET /api/v1/payroll/pay-elements/{id}`
- `PUT /api/v1/payroll/pay-elements/{id}/activate`
- `GET /api/v1/payroll/retroactive`
- `POST /api/v1/payroll/retroactive`
- `DELETE /api/v1/payroll/retroactive/{id}`
- `GET /api/v1/payroll/retroactive/{id}`
- `PUT /api/v1/payroll/retroactive/{id}/apply`
- `GET /api/v1/payroll/runs`
- `POST /api/v1/payroll/runs`
- `GET /api/v1/payroll/runs/{payrollRunId}`
- `PUT /api/v1/payroll/runs/{payrollRunId}/approve`
- `PUT /api/v1/payroll/runs/{payrollRunId}/close`
- `GET /api/v1/payroll/runs/{payrollRunId}/entries`
- `PUT /api/v1/payroll/runs/{payrollRunId}/initiate-payment`
- `PUT /api/v1/payroll/runs/{payrollRunId}/reject`
- `PUT /api/v1/payroll/runs/{payrollRunId}/validate`
- `GET /api/v1/payroll/tax-brackets`
- `POST /api/v1/payroll/tax-brackets`
- `DELETE /api/v1/payroll/tax-brackets/{id}`
- `GET /api/v1/payroll/tax-brackets/{id}`
- `PUT /api/v1/payroll/tax-brackets/{id}/activate`
- `GET /api/v1/payroll/variables`
- `POST /api/v1/payroll/variables`
- `GET /api/v1/payroll/variables/{employeeId}`

### Auth (auth)
- `GET /.well-known/oauth-authorization-server`
- `GET /.well-known/openid-configuration`
- `POST /api/auth/authorize`
- `POST /api/auth/captcha`
- `POST /api/auth/captcha/verify`
- `POST /api/auth/change-password`
- `POST /api/auth/discover-contexts`
- `POST /api/auth/discover-sign-up-contexts`
- `POST /api/auth/email-verification/confirm`
- `POST /api/auth/email-verification/request`
- `POST /api/auth/email-verification/resend`
- `POST /api/auth/forgot-password`
- `POST /api/auth/identify`
- `POST /api/auth/identity-migration/challenge`
- `POST /api/auth/identity-migration/confirm`
- `POST /api/auth/login`
- `POST /api/auth/login/mfa/confirm`
- `POST /api/auth/logout`
- `GET /api/auth/me/contexts`
- `GET /api/auth/me/memberships`
- `POST /api/auth/me/spaces`
- `DELETE /api/auth/me/spaces/{tenantId}`
- `POST /api/auth/me/spaces/{tenantId}/deletion-challenge`
- `GET /api/auth/me/workspaces`
- `POST /api/auth/mfa/confirm`
- `POST /api/auth/mfa/disable`
- `POST /api/auth/mfa/disable/challenge`
- `POST /api/auth/mfa/enable`
- `POST /api/auth/otp`
- `POST /api/auth/otp/verify`
- `POST /api/auth/password-reset/issue`
- `POST /api/auth/phone-verification/confirm`
- `POST /api/auth/phone-verification/request`
- `POST /api/auth/refresh`
- `POST /api/auth/register`
- `POST /api/auth/reset-password`
- `POST /api/auth/select-context`
- `POST /api/auth/sign-up`
- `POST /api/auth/switch-context`
- `POST /api/auth/users/{userId}/mfa-exemption`
- `POST /api/auth/users/{userId}/reset-password`
- `GET /api/users/me`
- `GET /api/users/me/applications`
- `PUT /api/users/me/avatar`
- `PUT /api/users/me/identity-onboarding`
- `PUT /api/users/me/onboarding`
- `PUT /api/users/me/plan`
- `GET /auth/reset-password`
- `POST /auth/reset-password`
- `GET /auth/verify-email`
- `POST /oauth2/introspect`
- `POST /oauth2/token`
- `GET /oauth2/userinfo`
- `POST /oauth2/userinfo`

### Organization (organization)
- `GET /api/agencies/{agencyId}/addresses`
- `POST /api/agencies/{agencyId}/addresses`
- `DELETE /api/agencies/{agencyId}/addresses/{addressId}`
- `GET /api/agencies/{agencyId}/affiliations`
- `POST /api/agencies/{agencyId}/affiliations`
- `GET /api/agencies/{agencyId}/contacts`
- `POST /api/agencies/{agencyId}/contacts`
- `DELETE /api/agencies/{agencyId}/contacts/{contactId}`
- `GET /api/agencies/{agencyId}/domains`
- `POST /api/agencies/{agencyId}/domains`
- `GET /api/agencies/{agencyId}/schedule`
- `POST /api/agencies/{agencyId}/schedule/exceptions`
- `DELETE /api/agencies/{agencyId}/schedule/exceptions/{exceptionId}`
- `PUT /api/agencies/{agencyId}/schedule/regular`
- `GET /api/agencies/{agencyId}/schedule/status`
- `GET /api/business-domains`
- `POST /api/business-domains`
- `GET /api/employees`
- `DELETE /api/employees/{membershipId}`
- `PUT /api/employees/{membershipId}`
- `POST /api/employees/{membershipId}/resend-invitation`
- `POST /api/employees/invitations/accept`
- `POST /api/employees/invite`
- `GET /api/employees/roles`
- `GET /api/organizations`
- `POST /api/organizations`
- `GET /api/organizations/{organizationId}`
- `PATCH /api/organizations/{organizationId}`
- `GET /api/organizations/{organizationId}/activities`
- `POST /api/organizations/{organizationId}/activities`
- `GET /api/organizations/{organizationId}/actors`
- `POST /api/organizations/{organizationId}/actors`
- `GET /api/organizations/{organizationId}/addresses`
- `POST /api/organizations/{organizationId}/addresses`
- `DELETE /api/organizations/{organizationId}/addresses/{addressId}`
- `GET /api/organizations/{organizationId}/agencies`
- `POST /api/organizations/{organizationId}/agencies`
- `PATCH /api/organizations/{organizationId}/agencies/{agencyId}`
- `POST /api/organizations/{organizationId}/agencies/{agencyId}/activate`
- `POST /api/organizations/{organizationId}/agencies/{agencyId}/close`
- `GET /api/organizations/{organizationId}/agencies/{agencyId}/operational-responsibilities`
- `POST /api/organizations/{organizationId}/agencies/{agencyId}/operational-responsibilities`
- `GET /api/organizations/{organizationId}/agencies/{agencyId}/operational-site-profile`
- `PUT /api/organizations/{organizationId}/agencies/{agencyId}/operational-site-profile`
- `GET /api/organizations/{organizationId}/agencies/{agencyId}/operational-site-readiness`
- `GET /api/organizations/{organizationId}/agencies/{agencyId}/physical-spaces`
- `POST /api/organizations/{organizationId}/agencies/{agencyId}/physical-spaces`
- `GET /api/organizations/{organizationId}/agencies/{agencyId}/physical-spaces/tree`
- `POST /api/organizations/{organizationId}/agencies/{agencyId}/suspend`
- `POST /api/organizations/{organizationId}/approve`
- `GET /api/organizations/{organizationId}/certifications`
- `POST /api/organizations/{organizationId}/certifications`
- `POST /api/organizations/{organizationId}/close`
- `POST /api/organizations/{organizationId}/commercial-subscriptions`
- `GET /api/organizations/{organizationId}/contacts`
- `POST /api/organizations/{organizationId}/contacts`
- `DELETE /api/organizations/{organizationId}/contacts/{contactId}`
- `GET /api/organizations/{organizationId}/delegation/change-requests`
- `POST /api/organizations/{organizationId}/delegation/change-requests`
- `POST /api/organizations/{organizationId}/delegation/change-requests/{requestId}/decision`
- `DELETE /api/organizations/{organizationId}/delegation/manager`
- `POST /api/organizations/{organizationId}/delegation/manager`
- `GET /api/organizations/{organizationId}/domains`
- `POST /api/organizations/{organizationId}/domains`
- `POST /api/organizations/{organizationId}/reject`
- `POST /api/organizations/{organizationId}/reopen`
- `GET /api/organizations/{organizationId}/services`
- `POST /api/organizations/{organizationId}/services`
- `DELETE /api/organizations/{organizationId}/services/{serviceCode}`
- `PATCH /api/organizations/{organizationId}/services/{serviceCode}/quota`
- `POST /api/organizations/{organizationId}/suspend`
- `POST /api/organizations/{organizationId}/transfer/{newOwnerId}`
- `GET /api/organizations/commercial-subscriptions/catalog`
- `POST /api/organizations/commercial-subscriptions/plans`
- `DELETE /api/organizations/commercial-subscriptions/plans/{planCode}`
- `PATCH /api/organizations/commercial-subscriptions/plans/{planCode}`
- `GET /api/organizations/my`
- `POST /api/organizations/opening-hours`
- `GET /api/organizations/opening-hours/{organizationId}/agencies/{agencyId}`
- `POST /api/organizations/points-of-interest`
- `GET /api/organizations/points-of-interest/{organizationId}/agencies/{agencyId}`
- `GET /api/organizations/search`
- `GET /api/organizations/services/catalog`
- `GET /api/organizations/services/packs`
- `GET /api/pois`
- `POST /api/pois`
- `DELETE /api/pois/link`
- `POST /api/pois/link`
- `GET /api/public/organizations/{organizationId}/branding`
- `GET /api/warehouses`
- `POST /api/warehouses`
- `DELETE /api/warehouses/{warehouseId}`
- `PATCH /api/warehouses/{warehouseId}`

### File (file)
- `POST /api/document-governance/documents/{documentLinkId}/reviews`
- `PUT /api/document-governance/organizations/{organizationId}/agencies/{agencyId}/policies/{targetType}/{documentCategory}`
- `GET /api/document-governance/organizations/{organizationId}/checklist/{targetType}/{targetId}`
- `GET /api/document-governance/organizations/{organizationId}/overview`
- `PUT /api/document-governance/organizations/{organizationId}/policies/{targetType}/{documentCategory}`
- `GET /api/document-governance/targets/{targetType}/{targetId}`
- `GET /api/document-hub/accounts/{userId}`
- `POST /api/document-hub/links`
- `GET /api/document-hub/organizations/{organizationId}`
- `GET /api/document-hub/organizations/{organizationId}/overview`
- `GET /api/document-hub/targets/{targetType}/{targetId}`
- `POST /api/files`
- `GET /api/files/{fileId}`
- `GET /api/files/{fileId}/content`
- `GET /api/files/{fileId}/metadata`
- `POST /api/files/{fileId}/reanalyze`
- `GET /api/files/{fileId}/review`
- `GET /api/files/{fileId}/signed-url`
- `GET /api/public/files/{tenantId}/{fileId}`

### Administration (administration)
- `GET /api/administration/audit`
- `GET /api/administration/governance/agencies`
- `POST /api/administration/governance/agencies/{agencyId}`
- `GET /api/administration/governance/business-actors`
- `POST /api/administration/governance/business-actors/{businessActorId}`
- `POST /api/administration/governance/business-actors/{primaryBusinessActorId}/merge/{duplicateBusinessActorId}`
- `GET /api/administration/governance/business-actors/all`
- `POST /api/administration/governance/identity-onboarding/{userId}`
- `GET /api/administration/governance/organizations`
- `POST /api/administration/governance/organizations/{organizationId}`
- `POST /api/administration/governance/organizations/{organizationId}/all`
- `GET /api/administration/governance/organizations/all`
- `POST /api/administration/operational-excellence/documents/{documentLinkId}/approve`
- `POST /api/administration/operational-excellence/organizations/{organizationId}/agencies/{agencyId}/commission-site`
- `GET /api/administration/operational-excellence/organizations/{organizationId}/agencies/{agencyId}/pilotage`
- `GET /api/administration/operational-excellence/organizations/{organizationId}/compliance`
- `POST /api/administration/operational-excellence/organizations/{organizationId}/inventory-campaigns/prepare`
- `GET /api/administration/operational-excellence/organizations/{organizationId}/pilotage`
- `GET /api/administration/operational-excellence/organizations/{organizationId}/timeline`
- `POST /api/administration/operational-excellence/resources/{resourceId}/commission`
- `POST /api/administration/operational-excellence/resources/{resourceId}/retire`
- `GET /api/administration/permissions`
- `GET /api/administration/profile-reviews`
- `POST /api/administration/profile-reviews/{reviewId}/reject`
- `POST /api/administration/profile-reviews/{reviewId}/validate`
- `GET /api/administration/profile-reviews/page`
- `GET /api/administration/profile-reviews/subjects/{subjectType}/{subjectId}`
- `GET /api/administration/role-templates`
- `GET /api/administration/roles`
- `POST /api/administration/roles`
- `DELETE /api/administration/roles/{roleId}`
- `GET /api/administration/roles/{roleId}`
- `PATCH /api/administration/roles/{roleId}`
- `POST /api/administration/roles/{roleId}/clone`
- `PUT /api/administration/roles/{roleId}/permissions`
- `POST /api/administration/roles/defaults`
- `GET /api/administration/settings/general-options`
- `PUT /api/administration/settings/general-options`
- `GET /api/administration/settings/platform-options`
- `PUT /api/administration/settings/platform-options`
- `GET /api/administration/users`
- `GET /api/administration/users/{userId}/roles`
- `POST /api/administration/users/{userId}/roles`
- `DELETE /api/administration/users/{userId}/roles/{assignmentId}`
- `GET /api/profile-review/business-actor/me`
- `GET /api/profile-review/organizations/{organizationId}`

## Fichiers générés

- `src/kernel/generated/hrmClient.ts`
- `src/kernel/generated/payrollClient.ts`
- `src/kernel/generated/authClient.ts`
- `src/kernel/generated/organizationClient.ts`
- `src/kernel/generated/fileClient.ts`
- `src/kernel/generated/administrationClient.ts`
- `src/kernel/generated/index.ts`

## Règle importante

Les endpoints ci-dessus sont ceux du noyau au moment de la génération. Si un module change, relancer
`yowyob sync` côté initializr plutôt que de corriger cette liste à la main.
